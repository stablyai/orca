import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { findIndexedRepoOwner } from '@/lib/workspace/ownership/repo-owner-index'
import {
  activityTabHostsOf,
  resolveActivityExecutionHostId
} from '@/lib/workspace/activity/activity-tab-hosts'
import { canonicalOrchestrationForRow } from '@/runtime/agent-orchestration/visible-agent-orchestration'
import { getStructuredAgentSessionTabs } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { entryWithRuntimeOrchestration } from '@/store/slices/agent-status/projection/worktree-agent-row-orchestration'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { getEnvironmentSshStateGeneration } from '@/store/slices/ssh/runtime-environment-ssh'
import { worktreeCatalogConfirmsAbsence } from '@/store/slices/worktrees/listing/worktree-catalog-absence'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import type { AppState } from '@/store/types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { chatPaneKeySessionId } from '#shared/agent-session/view/structured-agent-session-projection'
import {
  hasUnsettledOrchestrationDispatch,
  type AgentStatusEntry,
  type AgentStatusOrchestrationContext
} from '#shared/agent-status/contracts/agent-status-types'
import { parseAgentStatusPaneIdentity } from '#shared/agent-status/identity/agent-status-worktree-attribution'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { tabHasLivePty } from '#shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'

/** Whether a settled chat belongs to a checkout confirmed absent and has nothing live to keep open. */
export function isOrphanedCompletedActivityChat({
  missingWorktree,
  isChatPane,
  entry,
  worktreeId,
  tabHostId,
  worktreeMap,
  repos,
  hasLivePty,
  orchestration,
  rowOrchestration
}: {
  missingWorktree: boolean | undefined
  isChatPane: boolean
  entry: AgentStatusEntry
  worktreeId: string
  tabHostId: ExecutionHostId | null | undefined
  worktreeMap: ReadonlyMap<string, unknown>
  repos: readonly Repo[] | undefined
  hasLivePty: boolean
  orchestration: AgentStatusOrchestrationContext | undefined
  rowOrchestration: AgentStatusOrchestrationContext | undefined
}): boolean {
  // A deleted checkout has no tab to open. Retain its history and any active assignment.
  return Boolean(
    missingWorktree &&
    isChatPane &&
    entry.state === 'done' &&
    // A chat with no tab host can report a null connection on either a local or a paired repo.
    (entry.connectionId !== null ||
      tabHostId ||
      (!worktreeMap.has(worktreeId) &&
        findIndexedRepoOwner(repos, getRepoIdFromWorktreeId(worktreeId)))) &&
    !entry.structuredHostOwned &&
    !hasLivePty &&
    !hasUnsettledOrchestrationDispatch(orchestration) &&
    !hasUnsettledOrchestrationDispatch(rowOrchestration)
  )
}

/** True when no workspace backs `worktreeId`, so the list shows its panes under a stand-in. */
export function isDeletedActivityCheckout(state: AppState, worktreeId: string): boolean {
  return worktreeId !== FLOATING_TERMINAL_WORKTREE_ID && !state.getKnownWorktreeById(worktreeId)
}

/** The same for the rail dot and the unread badge, which read panes without building their rows. */
export function isOrphanedActivityAgentRow(
  state: AppState,
  worktreeId: string,
  entry: AgentStatusEntry
): boolean {
  if (entry.state !== 'done' || chatPaneKeySessionId(entry.paneKey) === null) {
    return false
  }
  const { paneKey } = entry
  const tab = state.agentStatusByPaneKey.projection.row(paneKey)?.tab
  const tabId = tab?.id ?? parseAgentStatusPaneIdentity(paneKey)?.tabId
  if (!tabId) {
    return false
  }
  const tabs = state.unifiedTabsByWorktree[worktreeId]
  const tabHosts = tabs && activityTabHostsOf(tabs)
  const hostId = resolveActivityExecutionHostId(tabId, entry, tab?.ptyId, tabHosts)
  if (
    hostId === undefined ||
    state.getKnownWorktreeById(worktreeId, hostId) ||
    !worktreeCatalogConfirmsAbsence(state, worktreeId, hostId)
  ) {
    return false
  }
  const orchestration = canonicalOrchestrationForRow(state, paneKey)
  return isOrphanedCompletedActivityChat({
    missingWorktree: true,
    isChatPane: true,
    entry,
    worktreeId,
    tabHostId: tabHosts?.get(tabId),
    worktreeMap: getIndexedWorktreeMap(selectWorktreesByRepo(state)),
    repos: state.repos,
    hasLivePty: tabHasLivePty(state.ptyIdsByTabId, tabId),
    orchestration,
    rowOrchestration: entryWithRuntimeOrchestration(
      entry,
      orchestration && { [paneKey]: orchestration }
    ).orchestration
  })
}

type ActivityCatalogs = Pick<AppState, 'worktreeCatalogAuthorityByRepoHost'>
const runtimeIdsByCatalog = new WeakMap<
  AppState['worktreeCatalogAuthorityByRepoHost'],
  Set<string>
>()

// A remote Git listing stops proving absence on reconnect, even while the catalog is unchanged.
export function activityCatalogConnections(state: ActivityCatalogs): string {
  const catalogs = state.worktreeCatalogAuthorityByRepoHost
  let ids = runtimeIdsByCatalog.get(catalogs)
  if (!ids) {
    ids = new Set()
    for (const catalog of Object.values(catalogs)) {
      if (catalog?.runtimeAuthority) {
        ids.add(catalog.runtimeAuthority.environmentId)
      }
    }
    runtimeIdsByCatalog.set(catalogs, ids)
  }
  let key = ''
  for (const id of ids) {
    key += `${getRuntimeEnvironmentConnectionGeneration(id)}:${getEnvironmentSshStateGeneration(id)},`
  }
  return key
}

function orphanedActivityRowInputs(state: AppState): readonly unknown[] {
  return [
    activityCatalogConnections(state),
    state.environmentSshStateEpoch,
    state.worktreeCatalogAuthorityByRepoHost,
    selectDetectedWorktreesByRepo(state),
    selectWorktreesByRepo(state),
    state.repos,
    state.runtimeEnvironments,
    state.sshConnectionStates,
    // Terminal tab writes keep the chat list.
    getStructuredAgentSessionTabs(state.unifiedTabsByWorktree),
    state.ptyIdsByTabId,
    state.runtimeAgentOrchestrationByPaneKey,
    state.remoteAgentOrchestrationByHost
  ]
}

/**
 * Orphan answers for one memoized pane scan. A catalog, tab or connection change re-asks only the rows
 * that scan asked about, so every pane is scanned again only when an answer changed.
 */
export function createOrphanedActivityRowCheck() {
  let inputs: readonly unknown[] = []
  let asked = new Map<AgentStatusEntry, { worktreeId: string; orphaned: boolean }>()
  let revision = 0
  return {
    /** A memo input for the scan; read with a store selector that also wakes on host statuses. */
    revision(state: AppState): number {
      if (asked.size === 0) {
        return revision
      }
      const next = orphanedActivityRowInputs(state)
      if (next.every((input, index) => Object.is(input, inputs[index]))) {
        return revision
      }
      inputs = next
      for (const [entry, { worktreeId, orphaned }] of asked) {
        if (isOrphanedActivityAgentRow(state, worktreeId, entry) !== orphaned) {
          revision += 1
          break
        }
      }
      return revision
    },
    startScan(state: AppState): (worktreeId: string, entry: AgentStatusEntry) => boolean {
      inputs = orphanedActivityRowInputs(state)
      const answers: typeof asked = new Map()
      asked = answers
      return (worktreeId, entry) => {
        const orphaned = isOrphanedActivityAgentRow(state, worktreeId, entry)
        answers.set(entry, { worktreeId, orphaned })
        return orphaned
      }
    }
  }
}
