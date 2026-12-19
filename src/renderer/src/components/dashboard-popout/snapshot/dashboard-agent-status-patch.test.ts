import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  EMPTY_DASHBOARD_SNAPSHOT,
  type DashboardCard
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { patchDashboardSnapshotFromAgentStatus } from './dashboard-agent-status-patch'

const HOOK_AT = Date.parse('2026-01-01T00:00:00Z')
const PANE = 'tab-1:leaf-1'

const card = (overrides: Partial<DashboardCard> = {}): DashboardCard => ({
  paneKey: PANE,
  ptyId: null,
  agentType: 'claude',
  bucket: 'working',
  dotState: 'working',
  task: 'list files',
  lastAgentMessage: 'Previous turn asked 1, 2, or 3?',
  repoId: 'repo',
  worktreeId: 'wt',
  tabId: 'tab-1',
  leafId: 'leaf-1',
  repoName: 'repo',
  worktreeName: 'wt',
  startedAt: HOOK_AT,
  finishedAt: null,
  stateChangedAt: HOOK_AT,
  statusUpdatedAt: HOOK_AT,
  unseen: false,
  ...overrides
})

const event = (overrides: Partial<AgentStatusIpcPayload>): AgentStatusIpcPayload => ({
  paneKey: PANE,
  connectionId: null,
  state: 'working',
  prompt: 'list files',
  agentType: 'claude',
  stateStartedAt: HOOK_AT,
  receivedAt: HOOK_AT + 1,
  ...overrides
})

describe('patchDashboardSnapshotFromAgentStatus lastAgentMessage', () => {
  it('clears the previous reply when a new done turn omits lastAssistantMessage', () => {
    const snapshot = { ...EMPTY_DASHBOARD_SNAPSHOT, cards: [card()] }
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot,
      event({
        state: 'done',
        stateStartedAt: HOOK_AT + 10,
        receivedAt: HOOK_AT + 10
      })
    )
    expect(result.snapshot.cards[0]).toMatchObject({
      bucket: 'attention',
      dotState: 'done',
      unseen: true,
      lastAgentMessage: undefined
    })
  })

  it('keeps the previous reply when a working update omits lastAssistantMessage', () => {
    const snapshot = { ...EMPTY_DASHBOARD_SNAPSHOT, cards: [card()] }
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot,
      event({
        state: 'working',
        stateStartedAt: HOOK_AT + 10,
        receivedAt: HOOK_AT + 10
      })
    )
    expect(result.snapshot.cards[0]?.lastAgentMessage).toBe('Previous turn asked 1, 2, or 3?')
  })
})
