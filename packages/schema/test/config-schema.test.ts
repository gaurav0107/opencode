import { expect, test } from "bun:test"
import { generate } from "../script/config-schema.js"
import { ConfigFlag } from "../src/config/flag.js"

test("published config schema keeps descriptions of nested optional fields", async () => {
  const schema = await generate()
  const experimental = schema.properties.experimental as { properties: Record<string, { description?: string }> }
  expect(experimental.properties.todo.description).toBe(ConfigFlag.registry.todo)
  expect(experimental.properties.subagent_depth.description).toStartWith("Maximum subagent nesting depth")
})
