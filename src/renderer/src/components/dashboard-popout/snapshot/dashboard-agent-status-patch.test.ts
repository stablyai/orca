import { expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { DashboardCard } from '#shared/agent-status/presentation/dashboard-snapshot'
import {
  DashboardStatusUpdates,
  patchDashboardSnapshotFromAgentStatus
} from './dashboard-agent-status-patch'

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

it('keeps the last terminal transition when two live events arrive in one millisecond', () => {
  const working = patched({})
  const done: AgentStatusIpcPayload = {
    paneKey: card.paneKey,
    connectionId: null,
    state: 'done',
    prompt: '',
    receivedAt: startedAt + 1,
    stateStartedAt: startedAt + 1
  }
  const current = patchDashboardSnapshotFromAgentStatus(
    { generatedAt: startedAt, cards: [working] },
    done
  ).snapshot
  expect(current.cards[0]).toMatchObject({
    bucket: 'done',
    unseen: true,
    finishedAt: startedAt + 1
  })
  const replay = { ...done, state: 'working' as const, isReplay: true }
  expect(patchDashboardSnapshotFromAgentStatus(current, replay).snapshot).toBe(current)
})

it('keeps a newer live terminal status through cached boards until main catches up', () => {
  const updates = new DashboardStatusUpdates()
  const working = { ...card, ptyId: 'pty', statusUpdatedAt: startedAt }
  const board = { generatedAt: startedAt, cards: [working] }
  const event: AgentStatusIpcPayload = {
    paneKey: card.paneKey,
    connectionId: null,
    state: 'waiting',
    prompt: 'Check the changes',
    receivedAt: startedAt + 1,
    stateStartedAt: startedAt + 1
  }
  patchDashboardSnapshotFromAgentStatus(board, event, updates)
  expect(updates.reconcile(board).cards[0].bucket).toBe('attention')
  const other = { ...working, paneKey: 'other:leaf' }
  const later = { generatedAt: startedAt + 2, cards: [other, { ...working, repoName: 'renamed' }] }
  const merged = updates.reconcile(later)
  expect(merged.cards[0]).toBe(other)
  expect(merged.cards[1]).toMatchObject({
    bucket: 'attention',
    repoName: 'renamed',
    task: 'Check the changes'
  })
  const replacement = { ...board, cards: [{ ...working, ptyId: 'new-pty' }] }
  expect(updates.reconcile(replacement)).toBe(replacement)
  expect(updates.reconcile(board)).toBe(board)
})

it('orders equal-time revisions and accepts the acknowledgment of the same observation', () => {
  const updates = new DashboardStatusUpdates()
  const statusOrder = { authorityId: 'host', incarnation: 1, revision: 4 }
  const working = { ...card, statusUpdatedAt: startedAt, statusOrder }
  const before = { generatedAt: startedAt, cards: [working] }
  const done: AgentStatusIpcPayload = {
    paneKey: card.paneKey,
    connectionId: null,
    state: 'done',
    prompt: '',
    receivedAt: startedAt,
    stateStartedAt: startedAt,
    observation: { ...statusOrder, revision: 5, origin: 'hook', observedAt: startedAt }
  }
  const live = patchDashboardSnapshotFromAgentStatus(before, done, updates).snapshot
  expect(updates.reconcile(before).cards[0].bucket).toBe('done')
  const older = {
    ...done,
    state: 'working' as const,
    observation: { ...done.observation!, revision: 4 }
  }
  expect(patchDashboardSnapshotFromAgentStatus(live, older).snapshot).toBe(live)
  const read = { ...live, cards: [{ ...live.cards[0], unseen: false, bucket: 'idle' as const }] }
  expect(updates.reconcile(read)).toBe(read)
  patchDashboardSnapshotFromAgentStatus(before, done, updates)
  updates.clear({ paneKey: card.paneKey })
  expect(updates.reconcile(before)).toBe(before)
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
