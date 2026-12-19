import { expect, it } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { workspaceWakePanes } from './slept-workspace-wake'

it('leaves completed panes asleep while recovering interrupted work on a workspace wake', () => {
  const worktreeId = 'repo::/project'
  const leafId = '12345678-1234-4123-8123-123456789abc'
  const pane = (
    tabId: string,
    origin: SleepingAgentSessionRecord['origin']
  ): SleepingAgentSessionRecord => ({
    paneKey: `${tabId}:${leafId}`,
    worktreeId,
    agent: 'claude',
    origin,
    state: 'done',
    providerSession: { key: 'session_id', id: tabId },
    prompt: '',
    capturedAt: 2,
    updatedAt: 1
  })
  const records = [
    pane('hibernated', 'worktree-sleep'),
    pane('idle', 'live'),
    { ...pane('interrupted', 'live'), interrupted: true },
    pane('quit', 'quit')
  ]

  expect(
    workspaceWakePanes(
      Object.fromEntries(records.map((record) => [record.paneKey, record])),
      worktreeId,
      () => true
    )
  ).toEqual([
    { worktreeId, tabId: 'interrupted', leafId },
    { worktreeId, tabId: 'quit', leafId }
  ])
})
