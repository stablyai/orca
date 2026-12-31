import { worktreeOwnerRowsTokenOf } from '@/lib/workspace/ownership/worktree-owner-rows-token'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  SEAM_TAB_MAP_FIELDS,
  SEAM_SCOPED_TAB_RECORD_FIELDS
} from '@/store/workspace-layout/seam-record-fields'
import { resolveQualifiedWorktreeExecutionOwner } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { structuredAgentSessionOwnerInputs } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getStructuredAgentSessionTabsByPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getAgentPaneExecutionHost } from '@/store/slices/agent-status/pane-authority/agent-pane-execution-host'
import { recordChangeReaches } from '@/store/record-transitions/keyed-record-change-reads'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'

export const agentRowFields = [
  ...workspaceOwnerKeys,
  SEAM_TAB_MAP_FIELDS[1],
  SEAM_SCOPED_TAB_RECORD_FIELDS[0],
  SEAM_SCOPED_TAB_RECORD_FIELDS[1],
  'agentStatusByPaneKey'
] as const
export type AgentRowState = Pick<AppState, (typeof agentRowFields)[number]>

const EMPTY_STAMPED_HOSTS: ReadonlyMap<string, ExecutionHostId | undefined> = new Map()
const EMPTY_TAB_IDS: ReadonlySet<string> = new Set()

function sameInputs(left: readonly unknown[], right: readonly unknown[]): boolean {
  if (left.length !== right.length) {
    return false
  }
  for (let i = 0; i < left.length; i += 1) {
    if (!Object.is(left[i], right[i])) {
      return false
    }
  }
  return true
}

function rowBelongsToHost(
  state: AgentRowState,
  row: DashboardAgentRow,
  hostId: ExecutionHostId,
  owner: ReturnType<typeof resolveQualifiedWorktreeExecutionOwner> | undefined,
  stampedHosts: ReadonlyMap<string, ExecutionHostId | undefined>
): boolean {
  const paneKey = row.activationPaneKey ?? row.paneKey
  const entry = state.agentStatusByPaneKey.get(paneKey) ?? row.entry
  const paneHost = getAgentPaneExecutionHost(
    state,
    paneKey,
    entry,
    row.tab.ptyId,
    stampedHosts.get(row.tab.id)
  )
  return (
    paneHost === hostId ||
    Boolean(paneHost && paneHost !== 'foreign' && owner?.ownHostIds.includes(paneHost))
  )
}

/**
 * Which host this workspace's rows run on. Fixed workspace sources are compared by reference and
 * the global tab-keyed layout/PTY maps by their changed keys, so other workspaces' writes skip it.
 */
export function createWorktreeAgentHostOwnership(worktreeId: string, hostId: ExecutionHostId) {
  let needsWorkspaceOwner = false
  // Shared selectors outlive mounted cards. Holding a catalog per card would also retain its indexes.
  let prevWorktreeOwners: unknown
  let prevRepos: AppState['repos'] | undefined
  let workspaceOwner: ReturnType<typeof resolveQualifiedWorktreeExecutionOwner> = null
  let recorded = false
  let prevUnifiedTabs: AppState['unifiedTabsByWorktree'][string] | undefined
  let prevOwnHosts: string | undefined
  let prevSessionOwnerInputs: readonly unknown[] | null = null
  let layouts: AppState['terminalLayoutsByTabId'] | undefined
  let ptys: AppState['ptyIdsByTabId'] | undefined
  let tabIds: ReadonlySet<string> = EMPTY_TAB_IDS
  const readTab = (key: string): boolean => tabIds.has(key)
  const syncWorkspaceOwner = (state: AgentRowState) => {
    const worktrees = selectWorktreesByRepo(state)
    const owners = worktreeOwnerRowsTokenOf(worktrees)
    if (prevWorktreeOwners !== owners || prevRepos !== state.repos) {
      prevWorktreeOwners = owners
      prevRepos = state.repos
      workspaceOwner = resolveQualifiedWorktreeExecutionOwner(
        worktrees,
        state.repos,
        worktreeId,
        hostId
      )
    }
  }
  return {
    /** Whether an input the last `record` read may have changed. */
    stale(state: AgentRowState): boolean {
      if (!recorded) {
        return true
      }
      syncWorkspaceOwner(state)
      if (
        prevUnifiedTabs !== state.unifiedTabsByWorktree[worktreeId] ||
        prevOwnHosts !== workspaceOwner?.ownHostIds.join()
      ) {
        return true
      }
      if (
        prevSessionOwnerInputs &&
        !sameInputs(
          structuredAgentSessionOwnerInputs(state, prevWorktreeOwners),
          prevSessionOwnerInputs
        )
      ) {
        return true
      }
      if (
        recordChangeReaches(state.terminalLayoutsByTabId, layouts, readTab) ||
        recordChangeReaches(state.ptyIdsByTabId, ptys, readTab)
      ) {
        return true
      }
      // Writes that missed these tabs are settled, so later reads walk only newer changes.
      layouts = state.terminalLayoutsByTabId
      ptys = state.ptyIdsByTabId
      return false
    },
    /** Notes what attributing `rows` reads, then returns the row predicate. */
    record(state: AgentRowState, rows: readonly (DashboardAgentRow | undefined)[]) {
      syncWorkspaceOwner(state)
      recorded = true
      const unifiedTabs = state.unifiedTabsByWorktree[worktreeId]
      prevUnifiedTabs = unifiedTabs
      needsWorkspaceOwner = false
      const chatTabs = getStructuredAgentSessionTabsByPaneKey(unifiedTabs)
      for (const tab of chatTabs.values()) {
        if (!tab.executionHostId) {
          needsWorkspaceOwner = true
          break
        }
      }
      // Tabless chat rows resolve their host from workspace owner inputs, not from a tab stamp.
      if (!needsWorkspaceOwner) {
        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i]
          const paneKey = row && (row.activationPaneKey ?? row.paneKey)
          if (paneKey && chatPaneKeySessionId(paneKey) && !chatTabs.has(paneKey)) {
            needsWorkspaceOwner = true
            break
          }
        }
      }
      prevOwnHosts = workspaceOwner?.ownHostIds.join()
      prevSessionOwnerInputs = needsWorkspaceOwner
        ? structuredAgentSessionOwnerInputs(state, prevWorktreeOwners)
        : null
      layouts = state.terminalLayoutsByTabId
      ptys = state.ptyIdsByTabId
      let nextTabIds: Set<string> | undefined
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i]
        const tabId = row && parsePaneKey(row.activationPaneKey ?? row.paneKey)?.tabId
        if (tabId) {
          ;(nextTabIds ??= new Set<string>()).add(tabId)
        }
      }
      tabIds = nextTabIds ?? EMPTY_TAB_IDS
      const owner = workspaceOwner
      let stampedHosts: Map<string, ExecutionHostId | undefined> | undefined
      if (unifiedTabs) {
        for (let i = 0; i < unifiedTabs.length; i += 1) {
          const tab = unifiedTabs[i]
          if (tab.contentType === 'terminal') {
            ;(stampedHosts ??= new Map()).set(tab.entityId, tab.executionHostId)
          }
        }
      }
      const resolvedStampedHosts = stampedHosts ?? EMPTY_STAMPED_HOSTS
      return (row: DashboardAgentRow): boolean =>
        rowBelongsToHost(state, row, hostId, owner, resolvedStampedHosts)
    }
  }
}
