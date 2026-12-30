import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import {
  agentAttentionTurnAt,
  isAgentSubjectUnread
} from '@/attention/agent-attention-acknowledgement'
import type { AppState } from '@/store/types'
import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import { recordChangeReaches } from '@/store/record-transitions/keyed-record-change-reads'
import { terminalBellUnreadForPane } from './agent-row-terminal-bell'
import {
  readAgentRowTurnRecords,
  type AgentRowUnreadState
} from '@/store/slices/agent-status/projection/dashboard-row-bucket'

/** A row's unread emphasis: a live row whose current turn its acknowledgement does not cover. */
export function isAgentRowUnvisited(
  row: Pick<DashboardAgentRow, 'rowSource' | 'entry'>,
  acknowledgedAt: number
): boolean {
  return row.rowSource === 'live' && acknowledgedAt < agentAttentionTurnAt(row.entry)
}

export function selectAgentRowsUnread(
  state: AgentRowUnreadState,
  agents: readonly Pick<DashboardAgentRow, 'paneKey'>[]
): boolean[] {
  const records = readAgentRowTurnRecords(state)
  return agents.map(
    (agent) =>
      isAgentSubjectUnread(records, agent.paneKey) ||
      terminalBellUnreadForPane(state.unreadTerminalTabs, agent.paneKey)
  )
}

/**
 * Unread per root key, re-read only when the roots, their workspace's projected rows, or one of
 * their acknowledgements change; other workspaces' writes return the previous result unread.
 */
export function createRootsUnreadSelector(worktreeId: string) {
  let roots: readonly string[] | undefined
  let projection: AgentStatusProjection | undefined
  let revision = 0
  let acknowledgements: AppState['acknowledgedAgentsByPaneKey'] | undefined
  let rootKeys: ReadonlySet<string> = new Set()
  let result: boolean[] = []
  const readsKey = (key: string): boolean => rootKeys.has(key)
  let unreadTerminalTabs: AppState['unreadTerminalTabs'] | undefined
  return (
    state: Pick<
      AppState,
      'agentStatusByPaneKey' | 'acknowledgedAgentsByPaneKey' | 'unreadTerminalTabs'
    >,
    nextRoots: readonly string[]
  ): boolean[] => {
    const nextProjection = state.agentStatusByPaneKey.projection
    const nextRevision = nextProjection.revision(worktreeId)
    const unchanged =
      nextRoots === roots &&
      nextProjection === projection &&
      nextRevision === revision &&
      state.unreadTerminalTabs === unreadTerminalTabs &&
      !recordChangeReaches(state.acknowledgedAgentsByPaneKey, acknowledgements, readsKey)
    unreadTerminalTabs = state.unreadTerminalTabs
    acknowledgements = state.acknowledgedAgentsByPaneKey
    if (unchanged) {
      return result
    }
    roots = nextRoots
    projection = nextProjection
    revision = nextRevision
    rootKeys = new Set(nextRoots)
    const next = selectAgentRowsUnread(
      state,
      nextRoots.map((paneKey) => ({ paneKey }))
    )
    if (next.length !== result.length || next.some((value, index) => value !== result[index])) {
      result = next
    }
    return result
  }
}
