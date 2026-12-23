import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { isAgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { peekOpenedAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-slot'
import type { AgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store'
import type { AgentSessionWorkspaceRekey } from '../../agent-session/records/agent-session-workspace-rekey'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/** Finds retired ids of local folder workspaces and moved folder projects in `worktreeMeta.priorWorktreeIds`. */
export function collectMigratedFolderWorktreePairs(
  store: Pick<
    RuntimeStore,
    | 'getRepos'
    | 'getAllWorktreeMeta'
    | 'getAllWorktreeMetaForHost'
    | 'getFolderWorkspaces'
    | 'getProjectGroups'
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
  const folderRepoIds = new Set(
    store
      .getRepos()
      .filter((repo) => isFolderRepo(repo) && isRepoOnCatalogHost(repo))
      .map((repo) => repo.id)
  )
  const metaById =
    store.getAllWorktreeMetaForHost?.(LOCAL_EXECUTION_HOST_ID) ?? store.getAllWorktreeMeta()
  const pairs: [string, string][] = []
  for (const [worktreeId, meta] of Object.entries(metaById)) {
    if (meta.hostId && meta.hostId !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    for (const priorId of meta.priorWorktreeIds ?? []) {
      const retired = priorId.startsWith('folder:')
        ? !activeLocalFolderKeys.has(priorId)
        : folderRepoIds.has(repoId) &&
          getRepoIdFromWorktreeId(priorId) === repoId &&
          !Object.hasOwn(metaById, priorId)
      if (retired) {
        pairs.push([priorId, worktreeId])
      }
    }
  }
  return pairs
}

export function priorWorkspaceIdsOfProject(
  store: Parameters<typeof collectMigratedFolderWorktreePairs>[0],
  repoId: string
): string[] {
  return collectMigratedFolderWorktreePairs(store)
    .filter(([, worktreeId]) => getRepoIdFromWorktreeId(worktreeId) === repoId)
    .map(([priorId]) => priorId)
}

export function peekActiveAgentSessionRecordStore(): AgentSessionRecordStore | null {
  return getStructuredAgentSessionHost()?.deps.store ?? peekOpenedAgentSessionRecordStore()
}

export function isNewerOrcaChatRefusal(error: unknown): boolean {
  return (
    isAgentSessionRefusalError(error) &&
    error.refusal.code === 'agent_session_journal_unreadable' &&
    error.refusal.details?.reason === 'journalWrittenByNewerOrca'
  )
}

export async function assertPersistedAgentSessionStoreWritable(
  hasPersistedStore: () => boolean,
  openStore: () => Promise<AgentSessionRecordStore>,
  excludesMovingChats?: (error: unknown) => Promise<boolean>
): Promise<void> {
  const opened = peekActiveAgentSessionRecordStore()
  if (!opened && !hasPersistedStore()) {
    return
  }
  let store = opened
  try {
    store ??= await openStore()
  } catch (error) {
    if (await excludesMovingChats?.(error)) {
      return
    }
    throw error
  }
  if (store.readOnly) {
    throw new Error(
      'Cannot move saved chats to another workspace while native chat history is open read-only from a newer Orca build.'
    )
  }
}

export async function reconcileMigratedFolderSessionsAtStartup(
  store: Pick<
    RuntimeStore,
    | 'getRepos'
    | 'getAllWorktreeMeta'
    | 'getAllWorktreeMetaForHost'
    | 'getFolderWorkspaces'
    | 'getProjectGroups'
    | 'flushPendingOrThrowAsync'
  >,
  rekey: (pairs: readonly (readonly [string, string])[]) => Promise<unknown>
): Promise<void> {
  const recordStore = peekActiveAgentSessionRecordStore()
  if (!recordStore || recordStore.readOnly) {
    return
  }
  const orphaned = collectMigratedFolderWorktreePairs(store).filter(([fromId]) =>
    recordStore.holdsLocalWorkspaceChats(fromId)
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
        durablePairs.has(`${fromId}\0${toId}`) && recordStore.holdsLocalWorkspaceChats(fromId)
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
  resolveTargetLocation: (toWorkspaceId: string) => AgentSessionExecutionLocation | null
): Promise<{ incomplete: boolean }> {
  if (recordStore.readOnly) {
    return { incomplete: worktreeIds.some(([fromId, toId]) => fromId !== toId) }
  }
  let incomplete = false
  const rekeys: AgentSessionWorkspaceRekey[] = []
  for (const [fromWorkspaceId, toWorkspaceId] of worktreeIds) {
    if (fromWorkspaceId === toWorkspaceId) {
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
      toWslDistro: target.wslDistro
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
