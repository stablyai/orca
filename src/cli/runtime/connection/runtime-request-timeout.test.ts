import { describe, expect, it } from 'vitest'
import { resolveRuntimeMethodTimeoutMs } from './runtime-request-timeout'

describe('bots.chat.reset deadline', () => {
  it('covers Home replacement plus the first message delivery budget', () => {
    expect(
      resolveRuntimeMethodTimeoutMs(
        'bots.chat.reset',
        { botId: 'bot-1', firstMessage: 'continue in the new Home' },
        60_000
      )
    ).toBe(120_000)
  })

  it('keeps the ordinary deadline for a reset without a first message', () => {
    expect(resolveRuntimeMethodTimeoutMs('bots.chat.reset', { botId: 'bot-1' }, 60_000)).toBe(
      60_000
    )
    expect(resolveRuntimeMethodTimeoutMs('bots.chat.reset', { firstMessage: '' }, 60_000)).toBe(
      60_000
    )
  })

  it('keeps a longer caller request timeout over the allowance', () => {
    expect(
      resolveRuntimeMethodTimeoutMs('bots.chat.reset', { firstMessage: 'handoff' }, 180_000)
    ).toBe(180_000)
  })
})
