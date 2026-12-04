import { describe, expect, it } from 'vitest'
import { BOT_METHODS } from './bots'

const method = BOT_METHODS.find((entry) => entry.name === 'bots.delete')!
const handler = method.handler as unknown as (
  params: Record<string, unknown>,
  context: unknown
) => Promise<unknown>

function context(caller: unknown): unknown {
  return { caller, runtime: {} }
}

describe('bots.delete owner approval gate', () => {
  it('refuses every agent caller before reading any bot', async () => {
    await expect(handler({ botId: 'bot-1' }, context({ kind: 'local-cli' }))).rejects.toThrow(
      'Only your owner deletes a bot'
    )
  })

  it('lets the desktop confirmation path past the owner gate', async () => {
    const failure = await handler({ botId: 'bot-1' }, context({ kind: 'desktop' })).catch(
      (error: unknown) => error
    )
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).not.toContain('Only your owner')
  })
})
