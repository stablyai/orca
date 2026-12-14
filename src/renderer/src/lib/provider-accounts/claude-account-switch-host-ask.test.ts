import { describe, expect, it, vi } from 'vitest'
import { announceHostMove } from './claude-account-switch-toasts'
import {
  nextHostAskGeneration,
  reaskUnheldClaudeSessions,
  withReaskedHostMove
} from './claude-account-switch-host-ask'
import type { ClaudeHostFolders } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'

vi.mock('./claude-account-switch-toasts', () => ({
  announceHostMove: vi.fn(),
  dismissHostAskToast: vi.fn()
}))
vi.mock('./claude-account-switch-unheld-sessions', () => ({ moveUnheldClaudeSessions: vi.fn() }))

const state: ClaudeHostFolders = { accounts: [] }
const reask = (after: string, askId: string, canRestart: number) =>
  reaskUnheldClaudeSessions({
    change: {
      target: { runtime: 'host' },
      before: { state, accountId: 'a' },
      after: { state, accountId: after }
    },
    move: { restarting: 0, notMoved: canRestart, canRestart, askId }
  })

describe('withReaskedHostMove', () => {
  it("grows only the same switch's Ask, never another switch's", () => {
    nextHostAskGeneration('local')
    reask('b', '1', 2)
    // The switch's slower reply still counts its plan; the re-ask grew it.
    expect(
      withReaskedHostMove(
        'local',
        { restarting: 0, notMoved: 1, canRestart: 1, askId: '1' },
        { accountId: 'b' }
      )
    ).toEqual({
      restarting: 0,
      notMoved: 2,
      canRestart: 2,
      askId: '1'
    })
    expect(withReaskedHostMove('local', undefined, { accountId: 'b' })?.canRestart).toBe(2)
    // A late re-ask from an earlier switch keeps out of a later one's reply.
    const later = { restarting: 0, notMoved: 1, canRestart: 1, askId: '2' }
    expect(withReaskedHostMove('local', later, { accountId: 'c' })).toBe(later)
    expect(withReaskedHostMove('local', undefined, { accountId: 'c' })).toBeUndefined()
    // Answering the re-ask keeps a slower reply from bringing it back.
    const restart = vi.mocked(announceHostMove).mock.calls.at(-1)?.[3]
    void restart?.()
    expect(withReaskedHostMove('local', undefined, { accountId: 'b' })).toBeUndefined()
    // Nor can the switch's own reply offer the answered Ask again.
    expect(
      withReaskedHostMove(
        'local',
        { restarting: 0, notMoved: 1, canRestart: 1, askId: '1' },
        { accountId: 'b' }
      )
    ).toEqual({ restarting: 0, notMoved: 0 })
    reask('b', '1', 2)
    // A new switch forgets the last one's re-ask.
    nextHostAskGeneration('local')
    expect(withReaskedHostMove('local', undefined, { accountId: 'b' })).toBeUndefined()
  })
})
