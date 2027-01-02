import { expect, it } from 'vitest'
import { samePendingChatLaunch, type PendingWorktreeCreation } from './pending-worktree-creation'

function pending(overrides: Partial<PendingWorktreeCreation> = {}): PendingWorktreeCreation {
  const entry = {
    creationId: 'create-1',
    phase: 'creating',
    status: 'creating',
    startedAt: 100,
    indeterminate: false,
    loaderVisible: true,
    chatLaunchPick: { agent: 'gajae-code', options: { model: 'anthropic/concrete' } },
    request: { repoId: 'repo', name: 'ws', setupDecision: {} },
    ...overrides
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pure guard reads only launch identity fields.
  return entry as PendingWorktreeCreation
}

it('keeps a confirmed model pick across checkoutProgress updates of the same launch', () => {
  const before = pending()
  const progressOnly = pending({ checkoutProgress: { percent: 40, completed: 4, total: 10 } })
  expect(samePendingChatLaunch(before, progressOnly)).toBe(true)
})

it('drops a stale approval when the launch attempt, options, agent or handoff changes', () => {
  const before = pending()
  expect(samePendingChatLaunch(before, pending({ startedAt: 101 }))).toBe(false)
  expect(samePendingChatLaunch(before, pending({ chatInputHandedOff: true }))).toBe(false)
  expect(samePendingChatLaunch(before, pending({ chatLaunchPick: undefined }))).toBe(false)
  expect(
    samePendingChatLaunch(
      before,
      pending({ chatLaunchPick: { agent: 'gajae-code', options: { model: 'anthropic/other' } } })
    )
  ).toBe(false)
  expect(
    samePendingChatLaunch(
      before,
      pending({ chatLaunchPick: { agent: 'claude', options: { model: 'anthropic/concrete' } } })
    )
  ).toBe(false)
})
