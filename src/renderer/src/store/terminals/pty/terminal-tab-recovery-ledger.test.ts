import { describe, expect, it } from 'vitest'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  admitTerminalRecoveryRemount,
  nextTerminalRecoveryLedger,
  settledTerminalRecoveryLedger,
  type TerminalRecoveryTrigger
} from './terminal-tab-recovery-ledger'

const tab: TerminalTab = {
  id: 'tab-1',
  ptyId: null,
  worktreeId: 'wt-1',
  title: 'Terminal',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
}

const request = (trigger: TerminalRecoveryTrigger, now: number) => ({
  reason: 'input-rejected-by-host' as const,
  trigger,
  now
})

function remount(current: TerminalTab, trigger: TerminalRecoveryTrigger, now: number): TerminalTab {
  const generation = (current.generation ?? 0) + 1
  return {
    ...current,
    generation,
    recovery: nextTerminalRecoveryLedger(current, request(trigger, now), generation)
  }
}

function settle(current: TerminalTab): TerminalTab {
  const recovery = settledTerminalRecoveryLedger(
    current,
    current.recovery?.generation ?? 0,
    'success'
  )
  return recovery ? { ...current, recovery } : current
}

const declinedBy = (current: TerminalTab, trigger: TerminalRecoveryTrigger, now: number) => {
  const admission = admitTerminalRecoveryRemount(current, request(trigger, now))
  return admission.admitted ? null : admission.declinedBy
}

describe('terminal recovery cap', () => {
  it('lets each user click past the cap once without raising it for automatic recovery', () => {
    let current = tab
    for (const now of [0, 60_000, 120_000]) {
      expect(declinedBy(current, 'automatic', now)).toBeNull()
      current = remount(current, 'automatic', now)
      expect(declinedBy(current, 'user', now + 1_000)).toBe('unsettled')
      current = settle(current)
    }

    expect(declinedBy(current, 'automatic', 180_000)).toBe('window-cap')
    expect(declinedBy(current, 'host-evidence', 180_000)).toBe('window-cap')
    expect(declinedBy(current, 'user', 180_000)).toBeNull()

    current = remount(current, 'user', 180_000)
    expect(declinedBy(current, 'user', 181_000)).toBe('unsettled')
    current = settle(current)
    expect(declinedBy(current, 'automatic', 200_000)).toBe('window-cap')
    // The first automatic attempt has left the window; the click still counts.
    expect(declinedBy(current, 'automatic', 310_000)).toBe('window-cap')
    expect(declinedBy(current, 'automatic', 361_000)).toBeNull()
  })
})
