import { describe, expect, it } from 'vitest'
import { resolveBotToolInput } from './bot-tool-details'

const tool = (allowPrivateAuthServer?: boolean) => ({
  name: 'intranet',
  url: 'https://mcp.example.com/mcp',
  transport: 'http' as const,
  headers: [],
  ...(allowPrivateAuthServer === undefined ? {} : { allowPrivateAuthServer })
})

describe("a tool's private sign-in trust", () => {
  it('is kept when an older editor omits it, and only an explicit false clears it', () => {
    const trusted = resolveBotToolInput(tool(true))
    expect(trusted).toMatchObject({ allowPrivateAuthServer: true })
    expect(resolveBotToolInput(tool(), trusted)).toMatchObject({ allowPrivateAuthServer: true })
    expect(resolveBotToolInput(tool(false), trusted)).not.toHaveProperty('allowPrivateAuthServer')
  })
})
