import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { hasAwakeStructuredChat } from '@/store/slices/agent-status/structured-sessions/structured-chat-slept-at'
import { resolveWorktreeStatusParts } from '@/lib/workspace/activity/worktree-status'
import { EMPTY_BROWSER_TABS, EMPTY_TABS } from './worktree-card-empty-inputs'
import {
  selectLivePtyIdsForWorktree,
  selectPaneForegroundAgentsForWorktree,
  selectTerminalLayoutRootsForWorktree,
  selectRuntimePaneTitlesForWorktree
} from './worktree-card-status-inputs'
import { selectWorktreeAgentActivitySummary } from './worktree-agent-activity-summary'
import { selectStoppedWslDistro } from '@/runtime/hosts/wsl/wsl-host-stopped-status'
import { selectWorkspaceRuntimeEnvironmentId } from '../../../../lib/workspace/ownership/workspace-runtime-environment'
import { parseRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import {
  isExecutionHostForWorktree,
  resolveQualifiedWorktreeExecutionOwner
} from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getSharedWorktreeAgentRowsSelector } from './worktree-agent-rows-projection'
import {
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  type AgentPaneActivityFlags,
  type WorktreeStatus
} from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import { isAgentStatusFresh } from '../../../../../../shared/agent-status/contracts/agent-status-freshness'

/** The Start card's rule: a pane with no server yet, or on the stopped one, ended with its distro. */
function withoutStoppedHostPtys(
  ptyIdsByTabId: Record<string, string[]>,
  stoppedEnvironmentId: string
): Record<string, string[]> {
  const live: Record<string, string[]> = {}
  for (const [tabId, ptyIds] of Object.entries(ptyIdsByTabId)) {
    const kept = ptyIds.filter((ptyId) => {
      const environmentId = parseRemoteRuntimePtyId(ptyId)?.environmentId
      return environmentId != null && environmentId !== stoppedEnvironmentId
    })
    if (kept.length > 0) {
      live[tabId] = kept.length === ptyIds.length ? ptyIds : kept
    }
  }
  return live
}

// Why the cheap check first: every card's selector runs on each store update, and few hosts stop.
function hasStoppedWslHost(state: {
  wslHostStatuses?: Record<string, { state: string }>
}): boolean {
  for (const id in state.wslHostStatuses) {
    if (state.wslHostStatuses[id]?.state === 'distro-stopped') {
      return true
    }
  }
  return false
}

function selectStoppedWorktreeEnvironmentId(state: AppState, worktreeId: string): string | null {
  if (!hasStoppedWslHost(state)) {
    return null
  }
  const owner = selectWorkspaceRuntimeEnvironmentId(state, worktreeId)
  return owner && selectStoppedWslDistro(state, owner) !== null ? owner : null
}

type StatusMemo = {
  allTabs: unknown
  allBrowserTabs: unknown
  anyStructuredChat: boolean
  ptyIdsByTabId: unknown
  stoppedEnvironmentId: string | null
  runtimePaneTitlesByTabId: unknown
  terminalLayoutRootsByTabId: unknown
  paneForegroundAgentByPaneKey: unknown
  summary: unknown
  agents: unknown
  unifiedTabs: unknown
  structuredChatSleptAtByPaneKey: unknown
  defaultOwnerHost: ExecutionHostId | undefined
  defaultOwnerWorktree: unknown
  qualifiedOwnerHost: ExecutionHostId | undefined
  qualifiedOwnerWorktree: unknown
  status: WorktreeStatus
  /** The terminal-title status before explicit agent rows rank over it. */
  titleStatus: WorktreeStatus
}

// Carry only the workspaces read in the previous snapshot, regardless of how many were visible.
let generation: {
  state: AppState
  byWorktreeId: Map<string, StatusMemo>
  carried: ReadonlyMap<string, StatusMemo> | undefined
} | null = null

export function selectWorktreeActivityStatus(
  statusInputs: AppState,
  worktreeId: string,
  hostId?: ExecutionHostId
): WorktreeStatus {
  if (generation?.state !== statusInputs) {
    generation = {
      state: statusInputs,
      byWorktreeId: new Map(),
      carried: generation?.byWorktreeId
    }
  }
  const { byWorktreeId, carried } = generation
  const key = hostId ? composeWorktreeHostIdentity(hostId, worktreeId) : worktreeId
  let memo = byWorktreeId.get(key)
  if (memo === undefined) {
    memo = resolveMemoizedStatus(statusInputs, worktreeId, carried?.get(key), hostId)
    byWorktreeId.set(key, memo)
  }
  return memo.status
}

/** What a workspace's terminal titles say before explicit agent rows rank over them: a failed hook on one
 *  pane outranks another tab's working title for the dot, but the work is still there. Same memo. */
export function selectWorktreeTitleActivityStatus(
  statusInputs: AppState,
  worktreeId: string
): WorktreeStatus {
  selectWorktreeActivityStatus(statusInputs, worktreeId)
  return generation!.byWorktreeId.get(worktreeId)!.titleStatus
}

function resolveMemoizedStatus(
  statusInputs: AppState,
  worktreeId: string,
  memo: StatusMemo | undefined,
  hostId?: ExecutionHostId
): StatusMemo {
  const summary = selectWorktreeAgentActivitySummary(statusInputs, worktreeId)
  const agents = hostId
    ? getSharedWorktreeAgentRowsSelector(worktreeId, hostId)(statusInputs)
    : undefined
  const stoppedOwner = selectStoppedWorktreeEnvironmentId(statusInputs, worktreeId)
  const stoppedEnvironment =
    hostId &&
    stoppedOwner &&
    !isExecutionHostForWorktree(
      statusInputs,
      worktreeId,
      hostId,
      toRuntimeExecutionHostId(stoppedOwner)
    )
      ? null
      : stoppedOwner
  const allTabs = statusInputs.tabsByWorktree[worktreeId] ?? EMPTY_TABS
  const allBrowserTabs = statusInputs.browserTabsByWorktree[worktreeId] ?? EMPTY_BROWSER_TABS
  const unifiedTabsForWorktree = statusInputs.unifiedTabsByWorktree[worktreeId]
  const anyStructuredChat = hasAwakeStructuredChat(
    unifiedTabsForWorktree,
    statusInputs.structuredChatSleptAtByPaneKey
  )
  const ptyIdsByTabId = selectLivePtyIdsForWorktree(statusInputs, worktreeId)
  const stoppedEnvironmentId = stoppedEnvironment
  const runtimePaneTitlesByTabId = selectRuntimePaneTitlesForWorktree(statusInputs, worktreeId)
  const terminalLayoutRootsByTabId = selectTerminalLayoutRootsForWorktree(statusInputs, worktreeId)
  const paneForegroundAgentByPaneKey = selectPaneForegroundAgentsForWorktree(
    statusInputs,
    worktreeId
  )
  const unifiedTabs = hostId ? unifiedTabsForWorktree : undefined
  const structuredChatSleptAtByPaneKey = hostId
    ? statusInputs.structuredChatSleptAtByPaneKey
    : undefined
  // Key on this worktree's resolved owner instead of whole worktreesByRepo/repos so unrelated updates hit cache.
  const worktreesByRepo = hostId ? selectWorktreesByRepo(statusInputs) : undefined
  const defaultOwner = hostId
    ? resolveQualifiedWorktreeExecutionOwner(worktreesByRepo, statusInputs.repos, worktreeId)
    : null
  const qualifiedOwner = hostId
    ? resolveQualifiedWorktreeExecutionOwner(
        worktreesByRepo,
        statusInputs.repos,
        worktreeId,
        hostId
      )
    : null
  const defaultOwnerHost = defaultOwner?.hostId
  const defaultOwnerWorktree = defaultOwner?.worktree
  const qualifiedOwnerHost = qualifiedOwner?.hostId
  const qualifiedOwnerWorktree = qualifiedOwner?.worktree
  if (
    memo &&
    memo.allTabs === allTabs &&
    memo.allBrowserTabs === allBrowserTabs &&
    memo.anyStructuredChat === anyStructuredChat &&
    memo.ptyIdsByTabId === ptyIdsByTabId &&
    memo.stoppedEnvironmentId === stoppedEnvironmentId &&
    memo.runtimePaneTitlesByTabId === runtimePaneTitlesByTabId &&
    memo.terminalLayoutRootsByTabId === terminalLayoutRootsByTabId &&
    memo.paneForegroundAgentByPaneKey === paneForegroundAgentByPaneKey &&
    memo.summary === summary &&
    memo.agents === agents &&
    memo.unifiedTabs === unifiedTabs &&
    memo.structuredChatSleptAtByPaneKey === structuredChatSleptAtByPaneKey &&
    memo.defaultOwnerHost === defaultOwnerHost &&
    memo.defaultOwnerWorktree === defaultOwnerWorktree &&
    memo.qualifiedOwnerHost === qualifiedOwnerHost &&
    memo.qualifiedOwnerWorktree === qualifiedOwnerWorktree
  ) {
    return memo
  }
  let tabs = allTabs
  let browserTabs = allBrowserTabs
  let hasStructuredChat = anyStructuredChat
  let flags: AgentPaneActivityFlags = summary
  if (hostId) {
    const unified = unifiedTabsForWorktree ?? []
    const hostByEntityId = new Map(unified.map((tab) => [tab.entityId, tab.executionHostId]))
    const defaultHost = defaultOwnerHost
    const belongs = (sourceHost: ExecutionHostId | 'foreign' | null | undefined): boolean =>
      isExecutionHostForWorktree(
        statusInputs,
        worktreeId,
        hostId,
        sourceHost ?? defaultHost ?? null
      )
    tabs = allTabs.filter((tab) => {
      const ptyId = ptyIdsByTabId[tab.id]?.[0] ?? tab.ptyId
      return belongs(
        hostByEntityId.get(tab.id) ??
          getPtyExecutionHost(ptyId) ??
          defaultHost ??
          (ptyId ? 'local' : null)
      )
    })
    browserTabs = allBrowserTabs.filter((tab) => belongs(hostByEntityId.get(tab.id)))
    hasStructuredChat = hasAwakeStructuredChat(
      unified.filter((tab) => belongs(tab.executionHostId)),
      statusInputs.structuredChatSleptAtByPaneKey
    )
    const ownedFlags = createAgentPaneActivityFlags()
    const now = Date.now()
    for (const { entry, state } of agents ?? []) {
      if (state === entry.state && !entry.restoredUnconfirmed && isAgentStatusFresh(entry, now)) {
        applyAgentPaneActivityFlags(ownedFlags, entry)
      }
    }
    flags = ownedFlags
  }
  const { status, heuristic } = resolveWorktreeStatusParts({
    tabs,
    browserTabs,
    hasStructuredChat,
    ptyIdsByTabId: stoppedEnvironmentId
      ? withoutStoppedHostPtys(ptyIdsByTabId, stoppedEnvironmentId)
      : ptyIdsByTabId,
    runtimePaneTitlesByTabId,
    agentStatusPaneIdsByTabId: summary.agentStatusPaneIdsByTabId,
    stalePaneIdsByTabId: summary.stalePaneIdsByTabId,
    terminalLayoutRootsByTabId,
    paneForegroundAgentByPaneKey,
    hasPermission: flags.hasPermission,
    hasLiveWorking: flags.hasLiveWorking,
    hasLiveMonitoring: flags.hasLiveMonitoring,
    hasFailed: flags.hasFailed,
    hasInterrupted: flags.hasInterrupted,
    hasUnconfirmed: flags.hasUnconfirmed,
    hasLiveDone: flags.hasLiveDone
  })
  return {
    allTabs,
    allBrowserTabs,
    anyStructuredChat,
    ptyIdsByTabId,
    stoppedEnvironmentId,
    runtimePaneTitlesByTabId,
    terminalLayoutRootsByTabId,
    paneForegroundAgentByPaneKey,
    summary,
    agents,
    unifiedTabs,
    structuredChatSleptAtByPaneKey,
    defaultOwnerHost,
    defaultOwnerWorktree,
    qualifiedOwnerHost,
    qualifiedOwnerWorktree,
    status,
    titleStatus: heuristic
  }
}

export function useWorktreeActivityStatus(worktreeId: string): WorktreeStatus {
  return useAppStore((state) => selectWorktreeActivityStatus(state, worktreeId))
}
