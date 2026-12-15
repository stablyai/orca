import { afterEach, expect, it, vi } from 'vitest'
import { peekSwitchAccountCheck } from './service-switch-account-check'
import {
  STALE_THRESHOLD_MS,
  type SwitchAccountCheckEntry,
  type SwitchAccountCheckResult
} from './service-types'

const NOW = Date.UTC(2026, 11, 12, 10, 0, 0)

afterEach(() => {
  vi.useRealTimers()
})

it('answers only from a settled, current check and never starts one', () => {
  vi.useFakeTimers({ now: NOW })
  const ok: SwitchAccountCheckResult = {
    kind: 'ok',
    reading: {
      provider: 'antigravity',
      session: null,
      weekly: null,
      updatedAt: NOW,
      error: null,
      status: 'ok'
    }
  }
  const checks = new Map<string, SwitchAccountCheckEntry>([
    [
      'antigravity:fresh',
      { status: 'settled', lastAuthenticatedAt: 5, result: ok, settledAt: NOW }
    ],
    [
      'antigravity:stale',
      {
        status: 'settled',
        lastAuthenticatedAt: 0,
        result: ok,
        settledAt: NOW - STALE_THRESHOLD_MS - 1
      }
    ],
    [
      'antigravity:rejected',
      {
        status: 'settled',
        lastAuthenticatedAt: 0,
        result: { kind: 'rejected', signedOutAt: 1 },
        settledAt: 0
      }
    ],
    [
      'antigravity:running',
      { status: 'in-flight', lastAuthenticatedAt: 0, promise: new Promise(() => {}) }
    ]
  ])
  const host = { checks, isEnabled: () => true }
  const peek = (id: string, at = 0) => peekSwitchAccountCheck(host, 'antigravity', id, at)
  expect(peek('fresh', 5)).toBe(ok)
  // A login that changed since the check reads as unchecked.
  expect(peek('fresh', 6)).toEqual({ kind: 'unchecked' })
  expect(peek('stale')).toEqual({ kind: 'unchecked' })
  expect(peek('rejected')).toEqual({ kind: 'rejected', signedOutAt: 1 })
  expect(peek('running')).toEqual({ kind: 'unchecked' })
  expect(peek('missing')).toEqual({ kind: 'unchecked' })
  expect(checks.size).toBe(4)
  expect(
    peekSwitchAccountCheck({ checks, isEnabled: () => false }, 'antigravity', 'fresh', 5)
  ).toEqual({ kind: 'skipped' })
})
