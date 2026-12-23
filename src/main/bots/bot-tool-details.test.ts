import { describe, expect, it } from 'vitest'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type { BotToolServer } from '../../shared/bot-tools'
import { resolveBotToolInput } from './bot-tool-details'

const savedHeader = (headers: Record<string, string>): BotToolServer => ({
  name: 'tool',
  url: 'https://example.com/mcp',
  headers
})
const savedEnv = (env: Record<string, string>): BotToolServer => ({
  name: 'tool',
  command: 'npx',
  args: [],
  env
})
const failureCode = (run: () => unknown): string => {
  try {
    run()
  } catch (error) {
    return error instanceof BotFailureError ? error.data.botFailure.code : 'not a bot failure'
  }
  return 'no error'
}

describe('resolveBotToolInput kept values', () => {
  it("finds a renamed header's saved value whatever its case", () => {
    const server = resolveBotToolInput(
      {
        name: 'tool',
        url: 'https://example.com/mcp',
        transport: 'http',
        headers: [{ key: 'authorization', keep: true }]
      },
      savedHeader({ Authorization: 'Bearer s' })
    )
    expect('url' in server && server.headers).toEqual({ authorization: 'Bearer s' })
  })

  it('keeps environment names exact', () => {
    expect(
      failureCode(() =>
        resolveBotToolInput(
          { name: 'tool', command: 'npx', args: [], env: [{ key: 'token', keep: true }] },
          savedEnv({ TOKEN: 's' }),
          'linux'
        )
      )
    ).toBe('toolSavedValueGone')
  })

  it('does not read Object.prototype for a kept name', () => {
    expect(
      failureCode(() =>
        resolveBotToolInput(
          {
            name: 'tool',
            url: 'https://example.com/mcp',
            transport: 'http',
            headers: [{ key: 'constructor', keep: true }]
          },
          savedHeader({})
        )
      )
    ).toBe('toolSavedValueGone')
  })
})
