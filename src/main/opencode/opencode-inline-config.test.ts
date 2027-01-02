import { expect, it } from 'vitest'
import { withOpenCodeMcpAppsEnabled } from './opencode-inline-config'

it('turns on MCP Apps without losing the rest of the inline config', () => {
  expect(
    JSON.parse(
      withOpenCodeMcpAppsEnabled('{"model":"x","experimental":{"env_secrets":true}}') ?? ''
    )
  ).toEqual({ model: 'x', experimental: { env_secrets: true, mcp_apps: true } })

  expect(JSON.parse(withOpenCodeMcpAppsEnabled(undefined) ?? '')).toEqual({
    experimental: { mcp_apps: true }
  })
})

it('leaves content it cannot rewrite without losing user configuration alone', () => {
  const jsonc = '{\n  // mine\n  "model": "x"\n}'
  expect(withOpenCodeMcpAppsEnabled(jsonc)).toBeNull()
  expect(withOpenCodeMcpAppsEnabled('{"experimental":false}')).toBeNull()
  expect(withOpenCodeMcpAppsEnabled('{"experimental":{"mcp_apps":true}}')).toBe(
    '{"experimental":{"mcp_apps":true}}'
  )
})
