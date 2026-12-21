import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  hasPersistedStructuredAgentSessionStore,
  peekOpenedAgentSessionRecordStore
} from '../../agent-session/records/agent-session-record-store-slot'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import type { AgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store'
import type {
  AgentSessionLaunchDirectoryRebase,
  AgentSessionWorkspaceRekey
} from '../../agent-session/records/agent-session-workspace-rekey'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/** Finds retired local `folder:<id>` keys recorded in `worktreeMeta.priorWorktreeIds`. */
export function collectMigratedFolderWorktreePairs(
  store: Pick<
    RuntimeStore,
    'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost' | 'getFolderWorkspaces' | 'getProjectGroups'
  >
): [string, string][] {
  const groups = store.getProjectGroups?.() ?? []
  const activeLocalFolderKeys = new Set<string>(
    (store.getFolderWorkspaces?.() ?? [])
      .filter(
        (workspace) => getFolderWorkspaceHostId(workspace, groups) === LOCAL_EXECUTION_HOST_ID
      )
      .map((workspace) => folderWorkspaceKey(workspace.id))
  )
  const metaById =
    store.getAllWorktreeMetaForHost?.(LOCAL_EXECUTION_HOST_ID) ?? store.getAllWorktreeMeta()
  const pairs: [string, string][] = []
  for (const [worktreeId, meta] of Object.entries(metaById)) {
    if (meta.hostId && meta.hostId !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    for (const priorId of meta.priorWorktreeIds ?? []) {
      if (priorId.startsWith('folder:') && !activeLocalFolderKeys.has(priorId)) {
        pairs.push([priorId, worktreeId])
      }
    }
  }
  return pairs
}

export function peekActiveAgentSessionRecordStore(): AgentSessionRecordStore | null {
  return getStructuredAgentSessionHost()?.deps.store ?? peekOpenedAgentSessionRecordStore()
}

/**
 * Path changes must not be committed before a persisted Native Chat store can adopt them.
 * A missing store is safe (there is nothing to rebase); an unopened or read-only persisted
 * store is not safe and must make the caller reject the catalog update.
 */
export function assertFolderWorkspaceSessionPathRebaseReady(): void {
  if (!hasPersistedStructuredAgentSessionStore(getProfileUserDataPath())) {
    return
  }
  const store = peekActiveAgentSessionRecordStore()
  if (!store) {
    throw new Error('native_chat_store_not_open_for_folder_workspace_path_rebase')
  }
  if (store.readOnly) {
    throw new Error('native_chat_store_read_only_for_folder_workspace_path_rebase')
  }
}

export async function assertPersistedAgentSessionStoreWritable(
  hasPersistedStore: () => boolean,
  openStore: () => Promise<AgentSessionRecordStore>,
  operation = 'upgrade project group'
): Promise<void> {
  const opened = peekActiveAgentSessionRecordStore()
  if (!opened && !hasPersistedStore()) {
    return
  }
  const store = opened ?? (await openStore())
  if (store.readOnly) {
    throw new Error(
      `Cannot ${operation} while native chat history is open read-only from a newer Orca build.`
    )
  }
}

export async function reconcileMigratedFolderSessionsAtStartup(
  store: Pick<
    RuntimeStore,
    | 'getAllWorktreeMeta'
    | 'getAllWorktreeMetaForHost'
    | 'getFolderWorkspaces'
    | 'getProjectGroups'
    | 'flushPendingOrThrowAsync'
  >,
  rekey: (pairs: readonly (readonly [string, string])[]) => Promise<unknown>
): Promise<void> {
  const recordStore = peekActiveAgentSessionRecordStore()
  if (!recordStore || recordStore.readOnly || !recordStore.hasLoadedLocalFolderWorkspaces()) {
    return
  }
  const orphaned = collectMigratedFolderWorktreePairs(store).filter(([fromId]) =>
    recordStore.hasLoadedLocalFolderWorkspace(fromId)
  )
  if (orphaned.length === 0) {
    return
  }
  try {
    // Only rekey pairs captured before the flush so any concurrent upgrade runs its own durable flush first.
    const durablePairs = new Set(orphaned.map(([fromId, toId]) => `${fromId}\0${toId}`))
    await store.flushPendingOrThrowAsync?.({ drainToStableGeneration: false, trackedOnly: true })
    const pairs = collectMigratedFolderWorktreePairs(store).filter(
      ([fromId, toId]) =>
        durablePairs.has(`${fromId}\0${toId}`) && recordStore.hasLoadedLocalFolderWorkspace(fromId)
    )
    if (pairs.length > 0) {
      await rekey(pairs)
    }
  } catch (error) {
    const logger = getStructuredAgentSessionHost()?.deps.logger
    if (logger) {
      logger.warn('reconciling migrated folder workspace chats failed', {
        scope: 'startup-workspace-rekey',
        error
      })
    } else {
      console.warn('[agent-session] reconciling migrated folder workspace chats failed', error)
    }
  }
}

export async function commitWorkspaceSessionRekeys(
  recordStore: Pick<AgentSessionRecordStore, 'readOnly' | 'rekeyWorkspaceLocations'>,
  worktreeIds: readonly (readonly [string, string])[],
  resolveTargetLocation: (toWorkspaceId: string) => AgentSessionExecutionLocation | null,
  options?: { rebaseLaunchDirectory?: AgentSessionLaunchDirectoryRebase }
): Promise<{ incomplete: boolean }> {
  const rebaseLaunchDirectory = options?.rebaseLaunchDirectory
  if (recordStore.readOnly) {
    return {
      incomplete: worktreeIds.some(
        ([fromId, toId]) => fromId !== toId || rebaseLaunchDirectory !== undefined
      )
    }
  }
  let incomplete = false
  const rekeys: AgentSessionWorkspaceRekey[] = []
  for (const [fromWorkspaceId, toWorkspaceId] of worktreeIds) {
    if (fromWorkspaceId === toWorkspaceId && !rebaseLaunchDirectory) {
      continue
    }
    let target: AgentSessionExecutionLocation | null = null
    try {
      target = resolveTargetLocation(toWorkspaceId)
    } catch (error) {
      incomplete = true
      const logger = getStructuredAgentSessionHost()?.deps.logger
      if (logger) {
        logger.warn('resolving migrated workspace session target failed', {
          scope: 'workspace-session-rekey',
          toWorkspaceId,
          error
        })
      } else {
        console.warn('[agent-session] resolving migrated workspace session target failed', error)
      }
      continue
    }
    if (!target) {
      incomplete = true
      continue
    }
    rekeys.push({
      fromWorkspaceId,
      toWorkspaceId,
      toWorkspaceKind: target.workspaceKind,
      executionHostId: target.executionHostId,
      toWslDistro: target.wslDistro,
      ...(rebaseLaunchDirectory ? { rebaseLaunchDirectory } : {})
    })
  }
  if (rekeys.length === 0) {
    return { incomplete }
  }
  const updatedSessionIds = await recordStore.rekeyWorkspaceLocations(rekeys)
  if (updatedSessionIds.length > 0) {
    getStructuredAgentSessionHost()?.tabs.rekeyWorkspaceLocations(updatedSessionIds)
  }
  return { incomplete }
}

export async function rebaseFolderWorkspaceSessionLaunchDirectories(args: {
  folderWorkspaceId: string
  executionHostId: AgentSessionExecutionLocation['executionHostId']
  fromRoot: string
  toRoot: string
}): Promise<void> {
  if (args.fromRoot === args.toRoot) {
    return
  }
  const chatStore = peekActiveAgentSessionRecordStore()
  if (!chatStore) {
    if (hasPersistedStructuredAgentSessionStore(getProfileUserDataPath())) {
      throw new Error('native_chat_store_not_open_for_folder_workspace_path_rebase')
    }
    return
  }
  if (chatStore.readOnly) {
    throw new Error('native_chat_store_read_only_for_folder_workspace_path_rebase')
  }
  const workspaceId = folderWorkspaceKey(args.folderWorkspaceId)
  try {
    await commitWorkspaceSessionRekeys(
      chatStore,
      [[workspaceId, workspaceId]],
      () => ({
        executionHostId: args.executionHostId,
        wslDistro: null,
        workspaceId,
        workspaceKind: 'folder'
      }),
      { rebaseLaunchDirectory: { fromRoot: args.fromRoot, toRoot: args.toRoot } }
    )
  } catch (error) {
    console.warn('[folder-workspaces] could not rebase native chat launch directories', error)
    throw error
  }
}
