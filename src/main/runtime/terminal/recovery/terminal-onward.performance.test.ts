import { expect, it, vi } from 'vitest'
import {
  rememberTerminalOnward,
  takeTerminalOnward,
  type PendingTerminalOnward
} from './terminal-usage-limit-onward'
import { makeRow, NOW } from './terminal-usage-limit.test-fixture'

it.each([100, 1000])('does no pending switch scan across %i panes', (count) => {
  const pending = new Map<string, PendingTerminalOnward>()
  const remember = (key: string) =>
    rememberTerminalOnward(
      pending,
      key,
      'claude',
      {
        paneForKey: () => ({ pty: { ptyId: 'next' } }),
        paneAccount: () => 'b'
      },
      { ptyId: 'old' },
      'a',
      { chain: 0, turnItemId: '1', turnEndedAt: NOW - 1 }
    )
  const leaf = '11111111-1111-4111-8111-111111111111'
  for (let i = 0; i < 64; i++) {
    remember(`other:${i}`)
  }
  const entries = vi.spyOn(pending, Symbol.iterator)
  const keys = vi.spyOn(pending, 'keys')
  const adapter = { provider: 'claude' as const, terminal: {} }
  const row = makeRow({
    mainAgent: {
      state: 'done',
      outcome: 'failure',
      stateStartedAt: NOW,
      failure: {
        error: 'authentication_failed',
        message: 'API Error: 401'
      }
    }
  })
  for (let i = 0; i < count; i++) {
    takeTerminalOnward(pending, `unrelated:${i}`, row, adapter)
  }
  expect(entries).not.toHaveBeenCalled()
  remember(`old:${leaf}`)
  expect(pending.size).toBe(64)
  expect(keys).toHaveBeenCalledTimes(1)
  expect(takeTerminalOnward(pending, `new:${leaf}`, row, adapter)?.accountId).toBe('b')
  expect(takeTerminalOnward(pending, `old:${leaf}`, row, adapter)).toBeNull()
  expect(entries).not.toHaveBeenCalled()
})
