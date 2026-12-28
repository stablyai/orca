import { expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { DashboardCard } from '#shared/agent-status/presentation/dashboard-snapshot'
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

it('requires an authoritative frame for an unconfirmed dispatch, ambiguous target or replay', () => {
  const event: AgentStatusIpcPayload = {
    paneKey: card.paneKey,
    connectionId: null,
    agentType: 'claude',
    state: 'working',
    prompt: '',
    receivedAt: startedAt + 100,
    stateStartedAt: startedAt + 10
  }
  for (const cards of [
    [{ ...card, dispatchOnly: true }],
    [card, { ...card, worktreeId: 'other' }],
    [{ ...card, dispatchId: 'ctx_B' }],
    [{ ...card, statusDecaysAt: startedAt + 1 }]
  ]) {
    const snapshot = { generatedAt: startedAt, cards }
    const result = patchDashboardSnapshotFromAgentStatus(snapshot, event)
    expect(result.matched).toBe(false)
    expect(result.snapshot).toBe(snapshot)
  }
  const snapshot = { generatedAt: startedAt, cards: [card] }
  expect(
    patchDashboardSnapshotFromAgentStatus(snapshot, { ...event, isReplay: true }).matched
  ).toBe(false)
})
