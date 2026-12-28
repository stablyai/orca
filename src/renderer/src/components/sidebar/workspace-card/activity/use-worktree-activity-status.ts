import { useMemo } from 'react'
import { SEAM_TAB_MAP_FIELDS } from '@/store/workspace-layout/seam-record-fields'
import { subscribeAppStoreKeys, useAppStoreFields } from '@/store/use-app-store-keys'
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
import { selectWorktreeAgentActivitySummary } from '@/store/slices/agent-status/projection/worktree-agent-activity-summary'
import { selectStoppedWslDistro } from '@/runtime/hosts/wsl/wsl-host-stopped-status'
import { selectWorkspaceRuntimeEnvironmentId } from '../../../../lib/workspace/ownership/workspace-runtime-environment'
import { parseRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import {
  isExecutionHostForWorktree,
  resolveQualifiedWorktreeExecutionOwner
} from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { agentRowFields } from './worktree-agent-host-ownership'
import { getSharedWorktreeAgentRowsSelector } from './worktree-agent-rows-projection'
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
import { hasUnsettledOrchestrationDispatch } from '#shared/agent-status/contracts/agent-status-types'
import { resolveWorktreeWorkState } from '#shared/worktree/row-display/worktree-work-state'

const SEAM_BROWSER_TAB_FIELDS = ['browserTabsByWorktree'] as const
export const worktreeActivityFields = [
  ...agentRowFields,
  'durableWorktreeLifecycleByHost',
  SEAM_TAB_MAP_FIELDS[0],
  ...SEAM_BROWSER_TAB_FIELDS,
  'structuredChatSleptAtByPaneKey',
  'paneForegroundAgentByPaneKey',
  'runtimePaneTitlesByTabId',
  'wslHostStatuses'
] as const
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

// Carry only the workspaces read in the previous snapshot, regardless of how many were visible.
let generation: {
  state: WeakRef<WorktreeActivityInputs>
  archivedPanes: ReturnType<typeof getArchivedPanes>
  byWorktreeId: Map<string, StatusMemo>
  carried: ReadonlyMap<string, StatusMemo> | undefined
} | null = null

export function selectWorktreeActivityStatus(
  statusInputs: WorktreeActivityInputs,
  worktreeId: string,
  hostId?: ExecutionHostId
): WorktreeStatus {
  const archivedPanes = getArchivedPanes()
  if (generation?.state.deref() !== statusInputs || generation.archivedPanes !== archivedPanes) {
    generation = {
      state: new WeakRef(statusInputs),
      archivedPanes,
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
  statusInputs: WorktreeActivityInputs,
  worktreeId: string
): WorktreeStatus {
  selectWorktreeActivityStatus(statusInputs, worktreeId)
  return generation!.byWorktreeId.get(worktreeId)!.titleStatus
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
    hostId ? selectWorktreesByRepo(statusInputs) : undefined,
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

function readLiveWorkerCompletionFlags(
  statusInputs: WorktreeActivityInputs,
  worktreeId: string,
  hostId?: ExecutionHostId
): { hasCompletedWorker: boolean; hasUnsettledWorker: boolean; hasFailedWorker: boolean } {
  if (!hostId) {
    const summary = selectWorktreeAgentActivitySummary(statusInputs, worktreeId)
    return {
      hasCompletedWorker: summary.hasCompletedWorker,
      hasUnsettledWorker: summary.hasUnsettledWorker,
      hasFailedWorker: summary.hasFailedWorker
    }
  }
  const agents = getSharedWorktreeAgentRowsSelector(worktreeId, hostId)(statusInputs)
  let hasCompletedWorker = false
  let hasUnsettledWorker = false
  let hasFailedWorker = false
  for (const { entry, rowSource } of agents) {
    // Synthetic subagent rows carry orchestration metadata without dispatchStatus; skip so idle subagents never suppress parent completion.
    if (rowSource === 'subagent') {
      continue
    }
    if (hasUnsettledOrchestrationDispatch(entry.orchestration)) {
      hasUnsettledWorker = true
    } else if (
      entry.orchestration?.dispatchStatus === 'failed' ||
      entry.orchestration?.dispatchStatus === 'circuit_broken'
    ) {
      hasFailedWorker = true
    } else if (
      entry.orchestration?.dispatchStatus === 'completed' &&
      entry.state === 'done' &&
      !entry.interrupted &&
      !entry.restoredUnconfirmed
    ) {
      hasCompletedWorker = true
    }
  }
  return { hasCompletedWorker, hasUnsettledWorker, hasFailedWorker }
}

export function selectWorktreeCompletedState(
  statusInputs: WorktreeActivityInputs,
  worktreeId: string,
  options: {
    hostId?: ExecutionHostId
    isMainWorktree?: boolean
    linkedPrState?: string | null
    createdAt?: number
    instanceId?: string
  } = {}
): boolean {
  const sidebarStatus = selectWorktreeActivityStatus(statusInputs, worktreeId, options.hostId)
  const { hasCompletedWorker, hasUnsettledWorker, hasFailedWorker } = readLiveWorkerCompletionFlags(
    statusInputs,
    worktreeId,
    options.hostId
  )
  const resolvedHost = options.hostId ?? LOCAL_EXECUTION_HOST_ID
  const producerHost =
    parseExecutionHostId(resolvedHost)?.kind === 'runtime' ? resolvedHost : LOCAL_EXECUTION_HOST_ID
  const durableSnapshot = statusInputs.durableWorktreeLifecycleByHost?.[producerHost]
  const rawDurableEntry =
    durableSnapshot?.entries[composeWorktreeHostIdentity(resolvedHost, worktreeId)]
  const sameCheckoutInstance =
    rawDurableEntry !== undefined &&
    (rawDurableEntry.instanceId === undefined ||
      options.instanceId === undefined ||
      rawDurableEntry.instanceId === options.instanceId) &&
    (rawDurableEntry.createdAt === undefined ||
      options.createdAt === undefined ||
      options.createdAt <= rawDurableEntry.createdAt)
  const durableEntry = sameCheckoutInstance ? rawDurableEntry : undefined

  const durableVetoed = durableEntry?.state === 'vetoed'
  const durableCompletedWorker =
    durableEntry?.state === 'completed' && durableEntry.completionReason === 'worker_done'
  const durableDoneItem =
    durableEntry?.state === 'completed' && durableEntry.completionReason === 'linked_item_done'

  return (
    resolveWorktreeWorkState({
      worktreeId,
      sidebarStatus,
      isMainWorktree: options.isMainWorktree,
      linkedPrState: options.linkedPrState,
      hasUnsettledDispatch: hasUnsettledWorker,
      latestDispatchStatus: hasFailedWorker
        ? 'failed'
        : durableVetoed
          ? null
          : durableCompletedWorker || hasCompletedWorker
            ? 'completed'
            : null,
      hasOpenLinkedItem: durableVetoed,
      hasDoneLinkedItem: durableDoneItem,
      evidenceUnavailable: durableSnapshot?.unavailable === true
    }).workState === 'completed'
  )
}

function createWorktreeActivitySelector(worktreeId: string, archived: ReadonlySet<string>) {
  let memo: StatusMemo | undefined
  return (inputs: WorktreeActivityInputs) => {
    memo = resolveMemoizedStatus(inputs, worktreeId, memo, undefined, archived)
    return memo.status
  }
}

export function useWorktreeActivityStatus(worktreeId: string): WorktreeStatus {
  // Archiving changes the status without an app store change.
  const archived = useArchivedPanes(worktreeId)
  const select = useMemo(
    () => createWorktreeActivitySelector(worktreeId, archived),
    [worktreeId, archived]
  )
  return useAppStoreFields(worktreeActivityFields, select)
}
