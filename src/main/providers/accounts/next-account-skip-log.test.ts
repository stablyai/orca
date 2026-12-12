import { afterEach, expect, it, vi } from 'vitest'
import { logNoAccountOnce } from './next-account-skip-log'

afterEach(() => vi.restoreAllMocks())

it('logs why no account could take over once per distinct result', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const cooling = {
    reason: 'all-cooling-down' as const,
    skipped: [{ id: 'b', reason: 'coolingDown' as const }]
  }

  expect(logNoAccountOnce('claude', cooling)).toBe(cooling)
  logNoAccountOnce('claude', { ...cooling })
  expect(warn).toHaveBeenCalledTimes(1)
  expect(warn.mock.calls[0][1]).toBe('["all-cooling-down",[{"id":"b","reason":"coolingDown"}]]')

  logNoAccountOnce('claude', { ...cooling, skipped: [{ id: 'b', reason: 'notSignedIn' }] })
  expect(warn).toHaveBeenCalledTimes(2)

  logNoAccountOnce('claude', { candidate: { id: 'b', label: 'B' } })
  logNoAccountOnce('claude', cooling)
  expect(warn).toHaveBeenCalledTimes(3)
})
