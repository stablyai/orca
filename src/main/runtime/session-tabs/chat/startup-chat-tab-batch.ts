// Startup chat-tab batch routing and unregistered-repo / deleted-folder filtering.

import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { getRepoIdFromWorktreeId, splitWorktreeId } from '../../../../shared/worktree/id'
import { isWslMoveWorkspaceSessionFrozen } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { isRecordedWslMovedFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import type { LayoutClientVisibility } from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type {
  BatchedChatTabCommand,
  BatchedChatTabStep
} from '../../../persistence/terminal-topology/pane-admission/chat-tab-batch-admission'
import { savedSessionId } from '../../agent-session/lifecycle/saved-structured-agent-session-restoration'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  chatTabLayoutCommand,
  resolveVisibleActiveGroupId,
  type ChatTabChange,
  type ChatTabLayoutCommand
} from './agent-session-tab-layout'
import {
  createChatTabLayoutQueue,
  type ChatTabApplyRun,
  type QueuedChatTabChange
} from './agent-session-tab-layout-queue'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { SavedPartitionCacheOwner } from '../../terminal/surface/saved-partition-layout-cache'
import type { TabSplit } from '../../../../shared/workspace-layout/tab-groups/tab-split-placement'
import type { SplitTabOpen } from '../layout/tab-split-open'

/** Skip opening saved tabs for unregistered repos or deleted folders that store-load purges, avoiding a purge/resurrect loop on every launch. */
export function filterRestorableStartupChatTabChanges(
  store: Pick<
    RuntimeStore,
    'getLoadValidRepoIds' | 'getRepos' | 'getRepo' | 'getFolderWorkspace' | 'getWorkspaceSession'
  > | null,
  changes: ReadonlyMap<string, readonly ChatTabChange[]>
): { worktreeId: string; changes: readonly ChatTabChange[] }[] {
  if (changes.size === 0) {
    return []
  }
  const localUnified = store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)?.unifiedTabs
  const loadValidRepoIds = store?.getLoadValidRepoIds?.()
  const registeredRepoIds =
    loadValidRepoIds ?? (store?.getRepos ? new Set(store.getRepos().map((repo) => repo.id)) : null)
  const canRestoreOpen = (worktreeId: string): boolean => {
    if (!store || worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
      return true
    }
    const scope = parseWorkspaceKey(worktreeId)
    if (scope?.type === 'folder') {
      // A moved folder's chats outlive its row.
      return (
        !store.getFolderWorkspace ||
        store.getFolderWorkspace(scope.folderWorkspaceId) !== undefined ||
        isRecordedWslMovedFolder(scope.folderWorkspaceId)
      )
    }
    // Null: load purged no repo's layout, so no open can resurrect one.
    if (loadValidRepoIds === null || (!registeredRepoIds && !store.getRepo)) {
      return true
    }
    const normalized = normalizeWorkspaceSessionKeyToWorkspaceId(worktreeId)
    if (!splitWorktreeId(normalized)) {
      return true
    }
    const repoId = getRepoIdFromWorktreeId(normalized)
    return (
      (registeredRepoIds?.has(repoId) ?? false) ||
      store.getRepo?.(repoId) !== undefined ||
      (localUnified !== undefined && Object.hasOwn(localUnified, worktreeId))
    )
  }
  const entries: { worktreeId: string; changes: readonly ChatTabChange[] }[] = []
  for (const [worktreeId, worktreeChanges] of changes) {
    const filtered = canRestoreOpen(worktreeId)
      ? worktreeChanges
      : worktreeChanges.filter((change) => 'close' in change)
    if (filtered.length > 0) {
      entries.push({ worktreeId, changes: filtered })
    }
  }
  return entries
}

/** Route queued chat-tab changes to their holding partitions as batched layout steps. */
export function buildPartitionChatTabBatches(
  changes: readonly QueuedChatTabChange[],
  routing: {
    hostIdsForTab: (worktreeId: string, tabId: string) => WorkspaceSessionPartitionId[]
    tryHostIdForWorktree: (worktreeId: string) => WorkspaceSessionPartitionId | null
    ownerPlacementVisibilityFor?: (
      command: BatchedChatTabCommand
    ) => LayoutClientVisibility | undefined
  }
): { hostId: WorkspaceSessionPartitionId; steps: BatchedChatTabStep[] }[] {
  const byHost = new Map<WorkspaceSessionPartitionId, BatchedChatTabStep[]>()
  for (const queued of changes) {
    const { worktreeId, change, eligible } = queued
    const kind = 'open' in change ? 'openAgentSessionTab' : 'closeTabs'
    if (isWslMoveWorkspaceSessionFrozen(worktreeId)) {
      console.warn(`[agent-session-tabs] ${kind} refused:`, 'wsl_move_in_progress')
      continue
    }
    const routed =
      'close' in change && change.tabId
        ? routing.hostIdsForTab(worktreeId, change.tabId)
        : [routing.tryHostIdForWorktree(worktreeId) ?? []].flat()
    if (!routed[0] || parseExecutionHostId(routed[0])?.kind === 'runtime') {
      console.warn(`[agent-session-tabs] ${kind} refused:`, 'host_not_owned')
      continue
    }
    const targets =
      'close' in change
        ? routed.filter((hostId) => parseExecutionHostId(hostId)?.kind !== 'runtime')
        : [routed[0]]
    const initialTabIds =
      'open' in change ? [change.open.tabId, change.open.placement?.afterTabId] : [change.tabId]
    const initialGroupIds =
      'open' in change && change.open.placement?.groupId
        ? [change.open.placement.groupId]
        : undefined
    const step: BatchedChatTabStep = {
      worktreeId,
      initialIds: {
        workspace: worktreeId,
        tabIds: initialTabIds,
        leafIds: [],
        ...(initialGroupIds ? { groupIds: initialGroupIds } : {})
      },
      nextCommand: (workspace, activeGroupId) => {
        if (eligible && !eligible()) {
          return null
        }
        const effectiveActiveGroupId = resolveVisibleActiveGroupId(
          activeGroupId,
          worktreeId,
          change,
          routing.ownerPlacementVisibilityFor
        )
        return chatTabLayoutCommand(workspace, effectiveActiveGroupId, worktreeId, change)
      },
      admitClose: (session, command) => {
        const tab = session.unifiedTabs?.[worktreeId]?.find(
          (candidate) => candidate.id === command.tabIds[0]
        )
        const sessionId = 'open' in change ? change.open.sessionId : change.close
        return !!tab && savedSessionId(tab) === sessionId
      },
      ...(routing.ownerPlacementVisibilityFor
        ? { visibilityFor: routing.ownerPlacementVisibilityFor }
        : {}),
      reopenAfterClose: 'open' in change
    }
    for (const hostId of targets) {
      let bucket = byHost.get(hostId)
      if (!bucket) {
        bucket = []
        byHost.set(hostId, bucket)
      }
      bucket.push(step)
    }
  }
  return [...byHost].map(([hostId, steps]) => ({ hostId, steps }))
}

/** Commit queued chat-tab changes across partitions via `store.applyChatTabBatch`; returns false when unavailable. */
export async function applyQueuedChatTabBatch(
  changes: readonly QueuedChatTabChange[],
  host: {
    store: Pick<RuntimeStore, 'applyChatTabBatch'> | null
    hostIdsForTab: (worktreeId: string, tabId: string) => WorkspaceSessionPartitionId[]
    tryHostIdForWorktree: (worktreeId: string) => WorkspaceSessionPartitionId | null
    ownerPlacementVisibilityFor?: (
      command: BatchedChatTabCommand
    ) => LayoutClientVisibility | undefined
    answerLayoutWrite: <T extends object>(
      request: () => Promise<T>
    ) => Promise<T & { frameSeq: number }>
  }
): Promise<boolean> {
  const applyBatch = host.store?.applyChatTabBatch
  if (typeof applyBatch !== 'function') {
    return false
  }
  const batches = buildPartitionChatTabBatches(changes, host)
  if (batches.length > 0) {
    const outcome = await host.answerLayoutWrite(() => applyBatch.call(host.store, batches))
    outcome.refused.forEach((r) => console.warn(`[agent-session-tabs] ${r.type} refused:`, r.code))
  }
  return true
}

/** Queue main-owned chat-tab entries together, or apply them directly on windowless hosts with the switch off. */
export function applyWindowlessChatTabEntries(
  entries: readonly { worktreeId: string; changes: readonly ChatTabChange[] }[],
  eligible: ((change: ChatTabChange) => boolean) | undefined,
  host: {
    queue: (changes: readonly QueuedChatTabChange[]) => Promise<void>
    hasAuthoritativeWindow: () => boolean
    sessionFor: (worktreeId: string) => WorkspaceSessionState | null
    hostIdFor: (worktreeId: string) => WorkspaceSessionPartitionId
    setSessionFor: (worktreeId: string, next: WorkspaceSessionState) => void
  }
): Promise<void> {
  if (entries.length === 0) {
    return Promise.resolve()
  }

  return host.queue(
    entries.flatMap(({ worktreeId, changes }) =>
      changes.map((change) => ({
        worktreeId,
        change,
        ...(eligible ? { eligible: () => eligible(change) } : {})
      }))
    )
  )
}

/** Build the runtime's serialized chat-tab layout queue with batched partition commits. */
export function createRuntimeChatTabLayoutQueue(host: {
  store: () =>
    | (Pick<RuntimeStore, 'applyChatTabBatch' | 'getHeldLayouts'> & SavedPartitionCacheOwner)
    | null
  sessionOf: (worktreeId: string) => WorkspaceSessionState | null
  hostIdOf: (worktreeId: string) => WorkspaceSessionPartitionId
  hostIdsForTab: (worktreeId: string, tabId: string) => WorkspaceSessionPartitionId[]
  tryHostIdForWorktree: (worktreeId: string) => WorkspaceSessionPartitionId | null
  ownerPlacementVisibilityFor: (
    command: BatchedChatTabCommand
  ) => LayoutClientVisibility | undefined
  apply: (command: ChatTabLayoutCommand, run?: ChatTabApplyRun) => Promise<LayoutApplyReply>
  openInSplit: (
    tab: SplitTabOpen,
    split: TabSplit,
    run: ChatTabApplyRun
  ) => Promise<LayoutApplyReply>
  answerLayoutWrite: <T extends object>(
    request: () => Promise<T>
  ) => Promise<T & { frameSeq: number }>
}) {
  return createChatTabLayoutQueue({
    sessionOf: host.sessionOf,
    hostIdOf: host.hostIdOf,
    cacheOwner: host.store,
    heldLayoutsOf: (hostId) => host.store()?.getHeldLayouts?.(hostId),
    ownerPlacementVisibilityFor: host.ownerPlacementVisibilityFor,
    apply: (command, run) =>
      run?.split && command.type === 'openAgentSessionTab'
        ? host.openInSplit(command, run.split, run)
        : host.apply(command, run),
    applyBatch: (changes) =>
      applyQueuedChatTabBatch(changes, {
        store: host.store(),
        hostIdsForTab: host.hostIdsForTab,
        tryHostIdForWorktree: host.tryHostIdForWorktree,
        ownerPlacementVisibilityFor: host.ownerPlacementVisibilityFor,
        answerLayoutWrite: host.answerLayoutWrite
      })
  })
}
