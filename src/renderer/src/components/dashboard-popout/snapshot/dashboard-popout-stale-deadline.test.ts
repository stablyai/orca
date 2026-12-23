import { describe, expect, it } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  EMPTY_DASHBOARD_SNAPSHOT,
  type DashboardCard
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { patchDashboardSnapshotFromAgentStatus } from './dashboard-agent-status-patch'
import { cardDeadline } from './useDashboardSnapshot'

const HOOK_AT = Date.parse('2026-01-01T00:00:00Z')
const MINUTE = 60_000
const PANE = 'tab-1:leaf-1'

const card = (overrides: Partial<DashboardCard> = {}): DashboardCard => ({
  paneKey: PANE,
  ptyId: null,
  agentType: 'claude',
  bucket: 'attention',
  dotState: 'waiting',
  task: '',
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
  state: 'waiting',
  prompt: '',
  agentType: 'claude',
  stateStartedAt: HOOK_AT,
  receivedAt: HOOK_AT,
  ...overrides
})

describe('dashboard pop-out stale deadline', () => {
  it('sets no deadline for a decayed dot or a card that never decays', () => {
    expect(cardDeadline(card({ dotState: 'idle', statusDecaysAt: HOOK_AT }))).toBeUndefined()
    expect(cardDeadline(card())).toBeUndefined()
  })

  it('patches the decay instant from the event evidence clock', () => {
    const snapshot = { ...EMPTY_DASHBOARD_SNAPSHOT, cards: [card()] }
    const result = patchDashboardSnapshotFromAgentStatus(
      snapshot,
      event({ receivedAt: HOOK_AT + 50 * MINUTE, evidenceObservedAt: HOOK_AT + 40 * MINUTE })
    )
    expect(result.snapshot.cards[0]?.statusDecaysAt).toBe(
      HOOK_AT + 40 * MINUTE + AGENT_STATUS_STALE_AFTER_MS
    )
  })
})
