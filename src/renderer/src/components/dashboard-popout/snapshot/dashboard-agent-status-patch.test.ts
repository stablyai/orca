import { expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { DashboardCard } from '#shared/agent-status/presentation/dashboard-snapshot'
import { acknowledgeDashboardAgents } from '@/components/dashboard/acknowledge-dashboard-agents'
import { useAppStore } from '@/store/index'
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

it('keeps a turn unread when it finished after the card a bulk read was clicked on', () => {
  const shown = patched({ state: 'done' })
  const read = [{ paneKey: 'tab:leaf', shownStateAt: shown.stateChangedAt }]
  const finishAt = (stateStartedAt: number): void =>
    useAppStore
      .getState()
      .setAgentStatus('tab:leaf', { state: 'done', prompt: '', agentType: 'claude' }, undefined, {
        updatedAt: stateStartedAt,
        stateStartedAt
      })

  finishAt(startedAt + 2)
  acknowledgeDashboardAgents(read, 'explicit')
  expect(useAppStore.getState().acknowledgedAgentsByPaneKey['tab:leaf']).toBeUndefined()

  useAppStore.setState(useAppStore.getInitialState(), true)
  finishAt(startedAt + 1)
  acknowledgeDashboardAgents(read, 'explicit')
  expect(useAppStore.getState().acknowledgedAgentsByPaneKey['tab:leaf']).toBeGreaterThan(startedAt)
})
