import { describe, expect, it } from 'vitest'
import { claudeLaunchToolsKey } from './claude-relay-kept-mode'

const relayed = (authorization: string) => ({
  calendar: {
    type: 'http' as const,
    url: 'http://127.0.0.1:4100/bot-tools/calendar-credential/mcp',
    headers: { authorization }
  }
})

describe('the key of the MCP servers a kept Claude agent launched with', () => {
  it('does not depend on how the relay key reached the agent', async () => {
    const literal = await claudeLaunchToolsKey(relayed('Bearer relay-key-for-test'))
    expect(await claudeLaunchToolsKey(relayed('Bearer ${ORCA_BOT_TOOLS_TOKEN}'))).toBe(literal)
    expect(await claudeLaunchToolsKey(relayed('Bearer another-relay-key'))).toBe(literal)
  })

  it('still tells apart a server elsewhere with its own authorization header', async () => {
    const own = (authorization: string) => ({
      docs: { type: 'http' as const, url: 'https://docs.example/mcp', headers: { authorization } }
    })
    expect(await claudeLaunchToolsKey(own('Bearer a'))).not.toBe(
      await claudeLaunchToolsKey(own('Bearer b'))
    )
  })
})
