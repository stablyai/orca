import { expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { DashboardSnapshot } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { patchDashboardSnapshotFromAgentStatus } from './dashboard-agent-status-patch'

const RECEIVED_AT = 2000

const snapshot: DashboardSnapshot = {
  generatedAt: RECEIVED_AT,
  cards: [
    {
      paneKey: 'pane',
      ptyId: null,
      agentType: 'claude',
      bucket: 'working',
      dotState: 'working',
      workingMode: 'monitoring',
      passiveWaitReason: 'ci',
      task: 'watch ci',
      repoId: 'repo',
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      leafId: null,
      repoName: 'repo',
      worktreeName: 'main',
      startedAt: 1000,
      finishedAt: null,
      stateChangedAt: 1000,
      statusUpdatedAt: RECEIVED_AT,
      unseen: false
    }
  ],
  workspaces: [],
  filterOptions: { projects: [], workspaceStatuses: [] },
  launchableAgentsByWorktreeId: {}
}

function patchedWith(event: Partial<AgentStatusIpcPayload>) {
  return patchDashboardSnapshotFromAgentStatus(snapshot, {
    paneKey: 'pane',
    worktreeId: 'wt-1',
    connectionId: null,
    state: 'working',
    workingMode: 'monitoring',
    prompt: 'watch ci',
    agentType: 'claude',
    receivedAt: RECEIVED_AT,
    stateStartedAt: 1000,
    ...event
  }).snapshot
}

it('drops a wait the host ended by restating the row under its old receipt', () => {
  const [card] = patchedWith({ evidenceObservedAt: RECEIVED_AT + 500 }).cards
  expect(card.passiveWaitReason).toBeUndefined()
  expect(card).toMatchObject({ bucket: 'working', statusUpdatedAt: RECEIVED_AT })
})

it.each<[string, Partial<AgentStatusIpcPayload>]>([
  ['an older event', { receivedAt: RECEIVED_AT - 1, evidenceObservedAt: RECEIVED_AT + 500 }],
  ['a same-receipt event with no newer evidence', { evidenceObservedAt: RECEIVED_AT }],
  ['a same-receipt event from an older host', {}],
  ['another workspace', { worktreeId: 'wt-2', evidenceObservedAt: RECEIVED_AT + 500 }]
])('ignores %s', (_kind, event) => {
  expect(patchedWith(event)).toBe(snapshot)
})
