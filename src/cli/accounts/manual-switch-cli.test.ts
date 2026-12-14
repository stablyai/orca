import { expect, it, vi } from 'vitest'
import type { ManualAccountSwitchResult } from '../../shared/agent-accounts/manual-account-switch-types'
import { formatManualSwitchCliNote, printAccountSelectResult } from './account-list-format'

function makeManualSwitch(
  overrides: Partial<ManualAccountSwitchResult> = {}
): ManualAccountSwitchResult {
  return {
    decision: 'keep',
    provider: 'claude',
    generation: 'claude:1',
    targetAccountId: 'acct-b',
    targetLabel: 'b@example.test',
    counts: { chats: 1, terminals: 0, workers: 0 },
    blocked: [],
    limitedMoved: 0,
    keptCount: 1,
    ...overrides
  }
}

it('formats CLI kept-session counts with singular, plural, zero omission, and blocked reasons', () => {
  expect(formatManualSwitchCliNote(undefined)).toBeNull()
  expect(formatManualSwitchCliNote(makeManualSwitch({ keptCount: 0 }))).toBeNull()
  expect(formatManualSwitchCliNote(makeManualSwitch({ keptCount: 1 }))).toBe(
    '1 running chat or terminal stayed on its account.'
  )
  expect(
    formatManualSwitchCliNote(
      makeManualSwitch({
        keptCount: 3,
        blocked: [
          {
            reason: 'opencode_separate_profile',
            count: 1,
            message:
              'This terminal uses a different OpenCode profile. Switch back to that profile to continue.'
          }
        ]
      })
    )
  ).toBe(
    '3 running chats and terminals stayed on their accounts. This terminal uses a different OpenCode profile. Switch back to that profile to continue.'
  )
})

it('writes CLI kept-session note to stdout in text mode and to stderr in JSON mode', () => {
  const note = makeManualSwitch({ keptCount: 2 })
  const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    printAccountSelectResult(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test stub; only accessed fields are populated.
      { ok: true, result: { activeAccountId: 'acct-b', manualSwitch: note } } as never,
      false,
      () => 'Claude accounts'
    )
    expect(logSpy).toHaveBeenCalledWith(
      'Claude accounts\n2 running chats and terminals stayed on their accounts.'
    )
    expect(stderrSpy).not.toHaveBeenCalled()

    logSpy.mockClear()
    printAccountSelectResult(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test stub; only accessed fields are populated.
      { ok: true, result: { activeAccountId: 'acct-b', manualSwitch: note } } as never,
      true,
      () => 'Claude accounts'
    )
    expect(stderrSpy).toHaveBeenCalledWith(
      '2 running chats and terminals stayed on their accounts.\n'
    )
    const jsonOut = String(logSpy.mock.calls[0]?.[0] ?? '')
    expect(() => JSON.parse(jsonOut)).not.toThrow()
  } finally {
    stderrSpy.mockRestore()
    logSpy.mockRestore()
  }
})
