import type { DashboardBucket } from '../../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { WorktreeAgentActivitySummary } from '@/store/slices/agent-status/projection/worktree-agent-activity-summary'
import type { WorktreeAttention } from '../../../../../../shared/sidebar-list/sorting/smart-attention'
import { KeyedDeadlines } from '../../../../../../shared/collections/keyed-deadlines'
import type { TabAgentPane } from '@/lib/agent-session/tab-identity/tab-agent-status-index'
import type { EvictionCandidateSpec } from '../live-status/agent-status-capacity-eviction'

export const EMPTY_KEYS: readonly string[] = Object.freeze([])

export const EMPTY_ICONS: readonly TabAgentPane[] = Object.freeze([])

export const FLAGS = [
  'hasPermission',
  'hasLiveWorking',
  'hasLiveMonitoring',
  'hasFailed',
  'hasInterrupted',
  'hasUnconfirmed',
  'hasLiveDone',
  'hasCompletedWorker',
  'hasUnsettledWorker',
  'hasFailedWorker'
] as const

export const emptySummary = (): WorktreeAgentActivitySummary => ({
  hasPermission: false,
  hasLiveWorking: false,
  hasLiveMonitoring: false,
  hasFailed: false,
  hasInterrupted: false,
  hasUnconfirmed: false,
  hasLiveDone: false,
  hasCompletedWorker: false,
  hasUnsettledWorker: false,
  hasFailedWorker: false,
  agentStatusPaneIdsByTabId: {},
  stalePaneIdsByTabId: {}
})

export const EMPTY_SUMMARY = emptySummary()

export type Contribution = {
  worktreeId: string
  flags: readonly string[]
  panes: readonly string[]
  stale: readonly string[]
  attention: WorktreeAttention
  fresh?: boolean
  titleState?: string
}

export type DashboardCounts = Readonly<Record<DashboardBucket, number>>

export const EMPTY_COUNTS: DashboardCounts = Object.freeze({
  attention: 0,
  working: 0,
  done: 0,
  idle: 0
})

export type CountedRow = { owner: string; bucket: DashboardBucket }

export type Candidate = EvictionCandidateSpec & { rank: number }

export type Bucket = {
  keys: Set<string>
  arrangement: readonly string[]
  revision: number
  counts: Map<string, number>
  summary: WorktreeAgentActivitySummary
  attention: KeyedDeadlines[]
}

export function bucket(): Bucket {
  return {
    keys: new Set(),
    arrangement: EMPTY_KEYS,
    revision: 0,
    counts: new Map(),
    summary: emptySummary(),
    attention: Array.from({ length: 4 }, () => new KeyedDeadlines())
  }
}

export type PreparedRow = {
  rows: DashboardAgentRow[]
  worktreeId?: string
  contribution?: Contribution
  tabId?: string
  candidate?: Omit<Candidate, 'rank'>
}
