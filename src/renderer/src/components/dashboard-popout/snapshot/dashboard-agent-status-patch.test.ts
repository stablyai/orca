import { expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  DashboardCard,
  DashboardSnapshot
} from '#shared/agent-status/presentation/dashboard-snapshot'
import { patchDashboardSnapshotFromAgentStatus } from './dashboard-agent-status-patch'

const startedAt = 1_800_000_000_000

const card: DashboardCard = {
  paneKey: 'tab:leaf',
  ptyId: null,
  agentType: 'claude',
  bucket: 'working',
  dotState: 'working',
  task: '',
  repoId: 'repo',
  worktreeId: 'repo::/wt',
  tabId: 'tab',
  leafId: 'leaf',
  repoName: 'repo',
  worktreeName: 'wt',
  startedAt,
  finishedAt: null,
  stateChangedAt: startedAt,
  unseen: false
}

function patched(overrides: Partial<AgentStatusIpcPayload>): DashboardCard {
  const event: AgentStatusIpcPayload = {
    paneKey: 'tab:leaf',
    connectionId: null,
    agentType: 'claude',
    state: 'working',
    prompt: '',
    receivedAt: startedAt + 1,
    stateStartedAt: startedAt + 1,
    ...overrides
  }
  return patchDashboardSnapshotFromAgentStatus({ generatedAt: 0, cards: [card] }, event).snapshot
    .cards[0]
}

it('gives a turn held by a watched background shell no decay deadline', () => {
  const monitoring = patched({
    workingMode: 'monitoring',
    mainAgent: { state: 'done', shellEndWatched: true, stateStartedAt: startedAt + 1 }
  })
  expect(monitoring.workingMode).toBe('monitoring')
  expect(monitoring.statusDecaysAt).toBeUndefined()
  expect(patched({}).statusDecaysAt).toBeTypeOf('number')
})

const RECEIVED_AT = startedAt + 1000

const waiting: DashboardSnapshot = {
  generatedAt: RECEIVED_AT,
  cards: [
    {
      ...card,
      workingMode: 'monitoring',
      passiveWaitReason: 'ci',
      statusUpdatedAt: RECEIVED_AT
    }
  ]
}

function patchedWait(event: Partial<AgentStatusIpcPayload>): DashboardSnapshot {
  return patchDashboardSnapshotFromAgentStatus(waiting, {
    paneKey: card.paneKey,
    worktreeId: card.worktreeId,
    connectionId: null,
    state: 'working',
    workingMode: 'monitoring',
    prompt: 'watch ci',
    agentType: 'claude',
    receivedAt: RECEIVED_AT,
    stateStartedAt: startedAt,
    ...event
  }).snapshot
}

it('drops a wait the host ended by restating the row under its old receipt', () => {
  const [ended] = patchedWait({ evidenceObservedAt: RECEIVED_AT + 500 }).cards
  expect(ended.passiveWaitReason).toBeUndefined()
  expect(ended).toMatchObject({ bucket: 'working', statusUpdatedAt: RECEIVED_AT })
})

it.each<[string, Partial<AgentStatusIpcPayload>]>([
  ['an older event', { receivedAt: RECEIVED_AT - 1, evidenceObservedAt: RECEIVED_AT + 500 }],
  ['a same-receipt event with no newer evidence', { evidenceObservedAt: RECEIVED_AT }],
  ['a same-receipt event from an older host', {}],
  ['another workspace', { worktreeId: 'wt-2', evidenceObservedAt: RECEIVED_AT + 500 }]
])('ignores %s', (_kind, event) => {
  expect(patchedWait(event)).toBe(waiting)
})

it('drops stale task, user message, and reply on an OMP session boundary', () => {
  const populated: DashboardCard = {
    ...card,
    agentType: 'omp',
    task: 'Fix the login flow',
    lastUserMessage: 'Fix the login flow',
    lastAgentMessage: 'Login flow fixed.'
  }
  const event: AgentStatusIpcPayload = {
    paneKey: 'tab:leaf',
    connectionId: null,
    agentType: 'omp',
    state: 'done',
    prompt: '',
    sessionBoundary: true,
    receivedAt: startedAt + 1,
    stateStartedAt: startedAt + 1
  }
  const next = patchDashboardSnapshotFromAgentStatus({ generatedAt: 0, cards: [populated] }, event)
    .snapshot.cards[0]

  expect(next.task).toBe('')
  expect(next.lastUserMessage).toBeUndefined()
  expect(next.lastAgentMessage).toBeUndefined()
})

it('preserves task, user message, and reply on a non-OMP session boundary', () => {
  const populated: DashboardCard = {
    ...card,
    agentType: 'claude',
    task: 'Refactor parser',
    lastUserMessage: 'Refactor parser',
    lastAgentMessage: 'Parser updated.'
  }
  const event: AgentStatusIpcPayload = {
    paneKey: 'tab:leaf',
    connectionId: null,
    agentType: 'claude',
    state: 'done',
    prompt: '',
    sessionBoundary: true,
    receivedAt: startedAt + 1,
    stateStartedAt: startedAt + 1
  }
  const next = patchDashboardSnapshotFromAgentStatus({ generatedAt: 0, cards: [populated] }, event)
    .snapshot.cards[0]

  expect(next.task).toBe('Refactor parser')
  expect(next.lastUserMessage).toBe('Refactor parser')
  expect(next.lastAgentMessage).toBe('Parser updated.')
})
