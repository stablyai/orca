import { expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { DashboardCard } from '#shared/agent-status/presentation/dashboard-snapshot'
import { createDashboardBoardProjection } from '@/components/dashboard/board/agent-board-projection'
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

it('shows a hidden child agent while it needs an answer or has no parent on the board', () => {
  const parent = { ...card, paneKey: 'tab:parent', leafId: 'parent' }
  const child = { ...card, parentPaneKey: 'tab:parent' }
  const projectBoard = createDashboardBoardProjection()
  const shown = (cards: DashboardCard[]) =>
    projectBoard(cards, false, false, '', {
      projects: [],
      workspaceStatuses: [],
      reviewStates: []
    }).visibleCards.map(({ paneKey }) => paneKey)
  const childTurns = (cards: DashboardCard[], state: AgentStatusIpcPayload['state'], at: number) =>
    patchDashboardSnapshotFromAgentStatus(
      { generatedAt: 0, cards },
      {
        paneKey: 'tab:leaf',
        connectionId: null,
        agentType: 'claude',
        state,
        prompt: '',
        receivedAt: startedAt + at,
        stateStartedAt: startedAt + at
      }
    ).snapshot.cards

  const running = [parent, child]
  expect(shown(running)).toEqual(['tab:parent'])
  const asking = childTurns(running, 'waiting', 1)
  expect(shown(asking)).toEqual(['tab:parent', 'tab:leaf'])
  expect(shown(childTurns(asking, 'working', 2))).toEqual(['tab:parent'])

  expect(shown([child])).toEqual(['tab:leaf'])
  expect(shown([{ ...parent, bucket: 'idle' }, child])).toEqual(['tab:leaf'])
  expect(shown([{ ...parent, parentPaneKey: 'tab:leaf' }, child])).toEqual(['tab:leaf'])
})

it('gives a turn held by a watched background shell no decay deadline', () => {
  const monitoring = patched({
    workingMode: 'monitoring',
    mainAgent: { state: 'done', shellEndWatched: true, stateStartedAt: startedAt + 1 }
  })
  expect(monitoring.workingMode).toBe('monitoring')
  expect(monitoring.statusDecaysAt).toBeUndefined()
  expect(patched({}).statusDecaysAt).toBeTypeOf('number')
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
