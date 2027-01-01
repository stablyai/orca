import { useCallback, useMemo } from 'react'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  useAppStateView,
  useAppViewExternalStore,
  type AppStateView
} from '@/store/retained-views/app-state-view'
import type { AppState } from '@/store/types'
import { hasAwakeStructuredChat } from '@/store/slices/agent-status/structured-sessions/structured-chat-slept-at'
import { resolveWorktreeStatusParts } from '@/lib/workspace/activity/worktree-status'
import { worktreeOwnerRowsTokenOf } from '@/lib/workspace/ownership/worktree-owner-rows-token'
import { EMPTY_BROWSER_TABS, EMPTY_TABS } from './worktree-card-empty-inputs'
import {
  selectLivePtyIdsForWorktree,
  selectPaneForegroundAgentsForWorktree,
  selectTerminalLayoutRootsForWorktree,
  selectRuntimePaneTitlesForWorktree
} from './worktree-card-status-inputs'
import { selectWorktreeAgentActivitySummary } from '@/store/slices/agent-status/projection/worktree-agent-activity-summary'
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
import { subscribeWorktreeActivityFor, worktreeActivityFields } from './worktree-activity-router'
import {
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  type AgentPaneActivityFlags,
  type WorktreeStatus
} from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import { useArchivedPanes, withoutArchivedRows } from '../../threads/unified/unarchived-agent-rows'
import {
  archivedForWorktree,
  subscribeArchivedPanes,
  useUnifiedThreads
} from '../../threads/unified/unified-threads-store'
import { isAgentStatusFresh } from '../../../../../../shared/agent-status/contracts/agent-status-freshness'

export { worktreeActivityFields }
export type WorktreeActivityInputs = Pick<AppState, (typeof worktreeActivityFields)[number]>

/** Panes the Unified sidebar archived, whose results no longer count; empty while it is off. */
export const getArchivedPanes = (): ReadonlyMap<string, ReadonlySet<string>> =>
  useUnifiedThreads.getState().archivedPanes

// Keep the shared snapshot for all workspaces, including forced agent projection updates.
export const subscribeWorktreeActivity = (listener: () => void): (() => void) => {
  const stopApp = subscribeAppStoreKeys(worktreeActivityFields, listener)
  const stopArchived = subscribeArchivedPanes(listener)
  return () => {
    stopApp()
    stopArchived()
  }
}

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

function selectStoppedWorktreeEnvironmentId(
  state: WorktreeActivityInputs,
  worktreeId: string
): string | null {
  if (!hasStoppedWslHost(state)) {
    return null
  }
  const owner = selectWorkspaceRuntimeEnvironmentId(state, worktreeId)
  return owner && selectStoppedWslDistro(state, owner) !== null ? owner : null
}

type StatusMemo = {
  inputs: readonly unknown[]
  status: WorktreeStatus
  /** The terminal-title status before explicit agent rows rank over it. */
  titleStatus: WorktreeStatus
}

const STATUS_MEMO_LRU_LIMIT = 2048
const memoByKey = new Map<string, StatusMemo>()

// Dedupe repeated reads of the same snapshot while persistent LRU preserves memos across routed updates.
let snapshotCache: {
  state: WeakRef<WorktreeActivityInputs>
  archivedPanes: ReturnType<typeof getArchivedPanes>
  resolved: Map<string, StatusMemo>
} | null = null

function readMemoLru(key: string): StatusMemo | undefined {
  const memo = memoByKey.get(key)
  if (memo !== undefined) {
    memoByKey.delete(key)
    memoByKey.set(key, memo)
  }
  return memo
}

function writeMemoLru(key: string, memo: StatusMemo): void {
  if (memoByKey.has(key)) {
    memoByKey.delete(key)
  } else if (memoByKey.size >= STATUS_MEMO_LRU_LIMIT) {
    const oldest = memoByKey.keys().next().value
    if (oldest !== undefined) {
      memoByKey.delete(oldest)
    }
  }
  memoByKey.set(key, memo)
}

function resolveCachedStatusMemo(
  statusInputs: WorktreeActivityInputs,
  worktreeId: string,
  hostId?: ExecutionHostId
): StatusMemo {
  const archivedPanes = getArchivedPanes()
  if (
    snapshotCache?.state.deref() !== statusInputs ||
    snapshotCache.archivedPanes !== archivedPanes
  ) {
    snapshotCache = {
      state: new WeakRef(statusInputs),
      archivedPanes,
      resolved: new Map()
    }
  }
  const key = hostId ? composeWorktreeHostIdentity(hostId, worktreeId) : worktreeId
  let memo = snapshotCache.resolved.get(key)
  if (memo === undefined) {
    const previous = readMemoLru(key)
    memo = resolveMemoizedStatus(statusInputs, worktreeId, previous, hostId)
    if (memo !== previous) {
      writeMemoLru(key, memo)
    }
    snapshotCache.resolved.set(key, memo)
  }
  return memo
}

export function selectWorktreeActivityStatus(
  statusInputs: WorktreeActivityInputs,
  worktreeId: string,
  hostId?: ExecutionHostId
): WorktreeStatus {
  return resolveCachedStatusMemo(statusInputs, worktreeId, hostId).status
}

/** What a workspace's terminal titles say before explicit agent rows rank over them: a failed hook on one
 *  pane outranks another tab's working title for the dot, but the work is still there. Same memo. */
export function selectWorktreeTitleActivityStatus(
  statusInputs: WorktreeActivityInputs,
  worktreeId: string
): WorktreeStatus {
  return resolveCachedStatusMemo(statusInputs, worktreeId).titleStatus
}

function resolveMemoizedStatus(
  statusInputs: WorktreeActivityInputs,
  worktreeId: string,
  memo: StatusMemo | undefined,
  hostId?: ExecutionHostId,
  archivedPanes = archivedForWorktree(useUnifiedThreads.getState(), worktreeId)
): StatusMemo {
  const summary = selectWorktreeAgentActivitySummary(statusInputs, worktreeId)
  const agents =
    hostId || archivedPanes.size > 0
      ? getSharedWorktreeAgentRowsSelector(worktreeId, hostId)(statusInputs)
      : undefined
  const hasArchived =
    archivedPanes.size > 0 && agents?.some((row) => archivedPanes.has(row.paneKey)) === true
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
  const inputs = [
    statusInputs.tabsByWorktree[worktreeId] ?? EMPTY_TABS,
    statusInputs.browserTabsByWorktree[worktreeId] ?? EMPTY_BROWSER_TABS,
    hasAwakeStructuredChat(
      statusInputs.unifiedTabsByWorktree[worktreeId],
      statusInputs.structuredChatSleptAtByPaneKey
    ),
    selectLivePtyIdsForWorktree(statusInputs, worktreeId),
    stoppedEnvironment,
    selectRuntimePaneTitlesForWorktree(statusInputs, worktreeId),
    selectTerminalLayoutRootsForWorktree(statusInputs, worktreeId),
    selectPaneForegroundAgentsForWorktree(statusInputs, worktreeId),
    summary,
    agents,
    hasArchived ? archivedPanes : undefined,
    hostId ? statusInputs.unifiedTabsByWorktree[worktreeId] : undefined,
    hostId ? statusInputs.structuredChatSleptAtByPaneKey : undefined,
    hostId ? worktreeOwnerRowsTokenOf(selectWorktreesByRepo(statusInputs)) : undefined,
    hostId ? statusInputs.repos : undefined
  ] as const
  if (memo && inputs.every((input, index) => input === memo.inputs[index])) {
    return memo
  }
  const [
    allTabs,
    allBrowserTabs,
    anyStructuredChat,
    ptyIdsByTabId,
    stoppedEnvironmentId,
    runtimePaneTitlesByTabId,
    terminalLayoutRootsByTabId,
    paneForegroundAgentByPaneKey
  ] = inputs
  let tabs = allTabs
  let browserTabs = allBrowserTabs
  let hasStructuredChat = anyStructuredChat
  let flags: AgentPaneActivityFlags = summary
  if (hostId) {
    const unifiedTabs = statusInputs.unifiedTabsByWorktree[worktreeId] ?? []
    const hostByEntityId = new Map(unifiedTabs.map((tab) => [tab.entityId, tab.executionHostId]))
    const defaultHost = resolveQualifiedWorktreeExecutionOwner(
      selectWorktreesByRepo(statusInputs),
      statusInputs.repos,
      worktreeId
    )?.hostId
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
      unifiedTabs.filter((tab) => belongs(tab.executionHostId)),
      statusInputs.structuredChatSleptAtByPaneKey
    )
  }
  if (agents && (hostId || hasArchived)) {
    const ownedFlags = createAgentPaneActivityFlags()
    const now = Date.now()
    for (const { entry, state } of withoutArchivedRows(agents, archivedPanes)) {
      if (
        state === entry.state &&
        !entry.restoredUnconfirmed &&
        !entry.paneSleep &&
        isAgentStatusFresh(entry, now)
      ) {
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
  return { inputs, status, titleStatus: heuristic }
}

function createWorktreeActivitySelector(worktreeId: string, archived: ReadonlySet<string>) {
  let memo: StatusMemo | undefined
  return (inputs: WorktreeActivityInputs) => {
    memo = resolveMemoizedStatus(inputs, worktreeId, memo, undefined, archived)
    return memo.status
  }
}

const initialViewState = (view: AppStateView): AppState =>
  typeof view.getInitialState === 'function' ? view.getInitialState() : view.getState()

export function useWorktreeActivityStatus(worktreeId: string): WorktreeStatus {
  const view = useAppStateView()
  // Archiving changes the status without an app store change.
  const archived = useArchivedPanes(worktreeId)
  const select = useMemo(
    () => createWorktreeActivitySelector(worktreeId, archived),
    [worktreeId, archived]
  )
  const subscribe = useCallback(
    (listener: () => void) => subscribeWorktreeActivityFor(worktreeId, listener),
    [worktreeId]
  )
  const getSnapshot = useCallback(() => select(view.getState()), [select, view])
  const getInitial = useCallback(() => select(initialViewState(view)), [select, view])
  return useAppViewExternalStore(subscribe, getSnapshot, getInitial)
}
