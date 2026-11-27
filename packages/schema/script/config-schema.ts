import { Schema } from "effect"
import { Config } from "../src/config.js"

interface JsonSchema {
  readonly [key: string]: unknown
  readonly properties?: Readonly<Record<string, JsonSchema>>
}

// V1 and V2 read the same opencode.json, and V2 normalizes V1 fields at load time, so the published schema accepts
// both. The V2 shape is generated from Config.Info; V1 is frozen in config-v1.json, the last schema the V1 runtime
// published. Fields only V1 understands are marked deprecated.
export async function generate() {
  const legacy: { $defs: Record<string, JsonSchema> } = await Bun.file(
    new URL("./config-v1.json", import.meta.url),
  ).json()
  const encoded = document(Config.Info)
  const type = document(Schema.toType(Config.Info))
  const current = describe(encoded.root, type.root, type.definitions)
  const definitions = Object.fromEntries(
    Object.entries(encoded.definitions).map(([key, schema]) => [
      key,
      describe(schema, type.definitions[key], type.definitions),
    ]),
  )
  const { Config: previous, ...legacyDefinitions } = legacy.$defs
  const shared = Object.keys(legacyDefinitions).filter((key) => key in definitions)
  if (shared.length) throw new Error(`V1 and V2 schema definitions share names: ${shared.join(", ")}`)

  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://opencode.ai/config.json",
    type: "object",
    properties: merge(current.properties ?? {}, previous.properties ?? {}),
    additionalProperties: false,
    $defs: { ...legacyDefinitions, ...definitions },
    allowComments: true,
    allowTrailingCommas: true,
  }
}

// Optional fields annotate their decoded side, which the encoded JSON Schema omits, so copy descriptions from the
// type-side document at every level, including nested objects, unions, arrays, records and definitions.
function describe(
  schema: JsonSchema,
  type: JsonSchema | undefined,
  definitions: Readonly<Record<string, JsonSchema>>,
): JsonSchema {
  const source = resolve(type, definitions)
  if (!source) return schema
  const anyOf = Array.isArray(schema.anyOf)
    ? (schema.anyOf as JsonSchema[]).map((option) =>
        describe(option, counterpart(option, source, definitions), definitions),
      )
    : undefined
  const items = isSchema(schema.items)
    ? describe(schema.items, branch(source, "items", definitions), definitions)
    : undefined
  const additional = isSchema(schema.additionalProperties)
    ? describe(schema.additionalProperties, branch(source, "additionalProperties", definitions), definitions)
    : undefined
  return {
    ...schema,
    ...(schema.properties && {
      properties: Object.fromEntries(
        Object.entries(schema.properties).map(([key, value]) => {
          const match = properties(source, definitions)?.[key]
          const described = describe(value, match, definitions)
          return [key, { ...described, description: match?.description ?? described.description }]
        }),
      ),
    }),
    ...(anyOf && { anyOf }),
    ...(items && { items }),
    ...(additional && { additionalProperties: additional }),
  }
}

function resolve(schema: JsonSchema | undefined, definitions: Readonly<Record<string, JsonSchema>>) {
  if (typeof schema?.$ref !== "string") return schema
  return definitions[schema.$ref.replace("#/$defs/", "")]
}

// A type-side field may wrap its encoded shape in a union (optional adds null), so look through it.
function options(schema: JsonSchema, definitions: Readonly<Record<string, JsonSchema>>) {
  return [schema, ...(Array.isArray(schema.anyOf) ? (schema.anyOf as JsonSchema[]) : [])]
    .map((option) => resolve(option, definitions))
    .filter((option) => option !== undefined)
}

function properties(schema: JsonSchema, definitions: Readonly<Record<string, JsonSchema>>) {
  return options(schema, definitions).find((option) => option.properties)?.properties
}

function branch(
  schema: JsonSchema,
  key: "items" | "additionalProperties",
  definitions: Readonly<Record<string, JsonSchema>>,
) {
  const found = options(schema, definitions).find((option) => isSchema(option[key]))?.[key]
  return isSchema(found) ? found : undefined
}

function counterpart(option: JsonSchema, schema: JsonSchema, definitions: Readonly<Record<string, JsonSchema>>) {
  const candidates = options(schema, definitions)
  if (option.properties) return candidates.find((candidate) => candidate.properties)
  if (option.items) return candidates.find((candidate) => candidate.items)
  return candidates.find((candidate) => candidate.type === option.type && candidate.type !== undefined)
}

function isSchema(value: unknown): value is JsonSchema {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

// Classes generate a root reference to their definition; plain structs generate the object inline.
function document(schema: Schema.Top) {
  const result = Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" })
  const all = result.definitions as Record<string, JsonSchema>
  if (typeof result.schema.$ref !== "string") return { root: result.schema as JsonSchema, definitions: all }
  const { [result.schema.$ref.replace("#/$defs/", "")]: root, ...definitions } = all
  return { root, definitions }
}

function merge(current: Readonly<Record<string, JsonSchema>>, previous: Readonly<Record<string, JsonSchema>>) {
  return Object.fromEntries([
    ...Object.entries(current).map(([key, schema]) => [key, previous[key] ? combine(schema, previous[key]) : schema]),
    ...Object.entries(previous)
      .filter(([key]) => !current[key])
      .map(([key, schema]) => [key, { ...schema, deprecated: true }]),
  ])
}

// Shared keys keep the V2 shape. Shared objects also accept their V1 properties, and keys whose type changed accept
// either shape.
function combine(current: JsonSchema, previous: JsonSchema): JsonSchema {
  const description = current.description ?? previous.description
  if (current.type === "object" && previous.type === "object")
    return {
      ...current,
      description,
      properties: merge(current.properties ?? {}, previous.properties ?? {}),
      additionalProperties:
        typeof current.additionalProperties === "object" || typeof previous.additionalProperties !== "object"
          ? current.additionalProperties
          : { ...previous.additionalProperties, deprecated: true },
    }
  if (current.type !== undefined && previous.type !== undefined && current.type !== previous.type)
    return { description, anyOf: [current, { ...previous, deprecated: true }] }
  return { ...current, description }
}

if (import.meta.main) {
  const target = process.argv[2]
  if (!target) throw new Error("A schema output path is required")
  await Bun.write(target, JSON.stringify(await generate(), null, 2) + "\n")
}
