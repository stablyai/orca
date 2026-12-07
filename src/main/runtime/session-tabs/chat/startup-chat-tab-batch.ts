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
import type { BatchedChatTabStep } from '../../../persistence/terminal-topology/pane-admission/chat-tab-batch-admission'
import { savedSessionId } from '../../agent-session/lifecycle/saved-structured-agent-session-restoration'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  chatTabLayoutCommand,
  withChatTabChanges,
  type ChatTabChange
} from './agent-session-tab-layout'
import type { QueuedChatTabChange } from './agent-session-tab-layout-queue'
import { windowOwns } from '../person/person-workspace-target'

/** Skip opening saved tabs for unregistered repos or deleted folders that store-load purges, avoiding a purge/resurrect loop on every launch. */
export function filterRestorableStartupChatTabChanges(
  store: Pick<
    RuntimeStore,
    'getRepos' | 'getRepo' | 'getFolderWorkspace' | 'getWorkspaceSession'
  > | null,
  changes: ReadonlyMap<string, readonly ChatTabChange[]>
): { worktreeId: string; changes: readonly ChatTabChange[] }[] {
  if (changes.size === 0) {
    return []
  }
  const localUnified = store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)?.unifiedTabs
  const registeredRepoIds = store?.getRepos
    ? new Set(store.getRepos().map((repo) => repo.id))
    : null
  const canRestoreOpen = (worktreeId: string): boolean => {
    if (!store || worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
      return true
    }
    const scope = parseWorkspaceKey(worktreeId)
    if (scope?.type === 'folder') {
      return (
        !store.getFolderWorkspace || store.getFolderWorkspace(scope.folderWorkspaceId) !== undefined
      )
    }
    if (!registeredRepoIds && !store.getRepo) {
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
      nextCommand: (workspace, activeGroupId) =>
        eligible && !eligible()
          ? null
          : chatTabLayoutCommand(workspace, activeGroupId, worktreeId, change),
      admitClose: (session, command) => {
        const tab = session.unifiedTabs?.[worktreeId]?.find(
          (candidate) => candidate.id === command.tabIds[0]
        )
        const sessionId = 'open' in change ? change.open.sessionId : change.close
        return !!tab && savedSessionId(tab) === sessionId
      },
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
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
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
  for (const { worktreeId, changes } of entries) {
    const session =
      windowOwns(worktreeId) && host.hasAuthoritativeWindow() ? null : host.sessionFor(worktreeId)
    const next =
      session &&
      withChatTabChanges(
        host.hostIdFor(worktreeId),
        session,
        worktreeId,
        eligible ? changes.filter(eligible) : changes
      )
    if (next) {
      host.setSessionFor(worktreeId, next)
    }
  }
  return Promise.resolve()
}
