import { describe, expect, it } from 'vitest'
import { EMPTY_BOT_LOOK, OPEN_FOR_MS, resolve, type BotLookState } from './bot-look-around-state'

const state: BotLookState = {
  ...EMPTY_BOT_LOOK,
  suggestions: [
    { id: 's', title: 'T', why: 'w', ask: 'a', createdAt: 0, runSessionId: 'run', status: 'open' }
  ]
}

describe('resolve', () => {
  it('refuses an open suggestion past its age, so no 30-day dismissal is recorded', () => {
    expect(resolve(state, 's', 'dismissed', OPEN_FOR_MS).outcome.ok).toBe(true)
    const late = resolve(state, 's', 'dismissed', OPEN_FOR_MS + 1)
    expect(late.outcome).toEqual({ ok: false, refusal: 'no_longer_listed' })
    expect(late.state).toBe(state)
  })
})
