import { beforeEach, expect, it, vi } from 'vitest'
import { recordCodexVoiceUsage, summarizeCodexVoiceUsage } from './codex-voice-usage-ledger'

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value)
    }
  })
})

it('counts a call that crosses local midnight on each day it ran', () => {
  recordCodexVoiceUsage(
    new Date(2026, 11, 1, 23, 59).getTime(),
    new Date(2026, 11, 2, 0, 3).getTime()
  )
  const stored: Record<string, number> = JSON.parse(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub above is the only storage.
    (window as unknown as { localStorage: Storage }).localStorage.getItem(
      'orca.codexVoiceUsage.v1'
    ) ?? '{}'
  )
  expect(stored).toEqual({ '2026-12-01': 60_000, '2026-12-02': 180_000 })
  expect(summarizeCodexVoiceUsage(stored, new Date(2026, 11, 2, 12))).toEqual({
    todayMs: 180_000,
    last7DaysMs: 240_000,
    totalMs: 240_000
  })
})
