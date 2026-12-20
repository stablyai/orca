import { realpath } from 'node:fs/promises'
import {
  getRepoExecutionHostId,
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import {
  normalizeRuntimePathForComparison,
  rebasePathInsideRoot
} from '../../../shared/file-access/cross-platform-path'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { PendingProjectChatRelocation, Repo } from '../../../shared/repository/repo-types'
import { windowsDriveSeparatorKey } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { rewriteWorktreeIdPath, splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { retireAtRestCommandContext } from '../../native-chat/agent-session-wire/options/at-rest-command-context'
import type { RelocatedWorktreePair } from '../../persistence/loading-store/project-catalog/relocate-project-path-record'
import { getResolvedFolderWorkspacePathStatus } from '../../project-groups/folder-workspace-path-status'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  commitWorkspaceSessionRekeys,
  assertFolderWorkspaceSessionPathRebaseReady,
  peekActiveAgentSessionRecordStore
} from '../../runtime/session-tabs/chat/migrated-folder-workspace-rekey'
import { getLocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import { withProjectPathMutation } from './project-path-mutation'
import { assertGitDestinationMatchesRepo } from './validate-relocated-project-git-root'

export type RelocateProjectPathStore = Pick<RuntimeStore, 'getRepos'> &
  Partial<
    Pick<
      RuntimeStore,
      | 'getProjects'
      | 'getSettings'
      | 'updateProjectHostSetup'
      | 'relocateProjectPath'
      | 'setPendingProjectChatRelocation'
      | 'flushPendingOrThrowAsync'
    >
  >

function mapChatWorkspaceId(
  repo: Pick<Repo, 'id' | 'kind' | 'folderUpgradeGitRootPath'>,
  workspaceId: string,
  oldRoot: string,
  newRoot: string
): string | null {
  const parsed = splitWorktreeIdForFilesystem(workspaceId)
  if (!parsed || parsed.repoId !== repo.id) {
    return null
  }
  const rebasedPath = rebasePathInsideRoot(parsed.worktreePath, oldRoot, newRoot)
  if (!rebasedPath) {
    return null
  }
  const rewritten = rewriteWorktreeIdPath(workspaceId, () => rebasedPath)
  return isFolderRepo(repo) || repo.folderUpgradeGitRootPath
    ? rewritten
    : windowsDriveSeparatorKey(rewritten)
}

async function rekeyRelocatedProjectChats(
  store: RelocateProjectPathStore,
  oldRepo: Repo,
  destinationPath: string,
  movedPairs: readonly RelocatedWorktreePair[],
  persistDiscoveredPairs: (pairs: RelocatedWorktreePair[]) => Promise<void>
): Promise<readonly RelocatedWorktreePair[]> {
  // Do not let a project relocation look successful when persisted chats cannot
  // adopt the new workspace path yet. The pending catalog marker is only useful
  // if the caller receives a failure and retries after the store is available.
  assertFolderWorkspaceSessionPathRebaseReady()
  const chatStore = peekActiveAgentSessionRecordStore()
  if (!chatStore) {
    return movedPairs
  }
  if (chatStore.readOnly) {
    throw new Error('Native chat history is read-only.')
  }
  const executionHostId = getRepoExecutionHostId(oldRepo)
  const rekeyMap = new Map<string, string>()
  for (const { oldId, newId } of movedPairs) {
    rekeyMap.set(oldId, newId)
  }
  const knownDestinations = new Set(rekeyMap.values())
  const extraPairs: RelocatedWorktreePair[] = []
  for (const record of chatStore.listRecords()) {
    if (record.location.executionHostId !== executionHostId) {
      continue
    }
    const { workspaceId } = record.location
    // A completed destination can still be under fromRoot when moving to an ancestor.
    if (rekeyMap.has(workspaceId) || knownDestinations.has(workspaceId)) {
      continue
    }
    const mapped = mapChatWorkspaceId(oldRepo, workspaceId, oldRepo.path, destinationPath)
    if (mapped) {
      rekeyMap.set(workspaceId, mapped)
      extraPairs.push({ oldId: workspaceId, newId: mapped })
    }
  }
  if (rekeyMap.size === 0) {
    return movedPairs
  }
  if ([...rekeyMap].some(([from, to]) => from !== to && rekeyMap.has(to))) {
    throw new Error('Overlapping native chat relocation paths cannot be safely retried.')
  }
  const discoveredPairs = extraPairs.length > 0 ? [...movedPairs, ...extraPairs] : null
  if (discoveredPairs) {
    await persistDiscoveredPairs(discoveredPairs)
  }
  const wslDistro =
    getLocalProjectWorktreeGitOptions(store, { ...oldRepo, path: destinationPath }).wslDistro ??
    null
  const { incomplete } = await commitWorkspaceSessionRekeys(
    chatStore,
    [...rekeyMap.entries()],
    (workspaceId) => ({
      executionHostId,
      wslDistro,
      workspaceId,
      workspaceKind: 'git-worktree'
    }),
    { rebaseLaunchDirectory: { fromRoot: oldRepo.path, toRoot: destinationPath } }
  )
  if (incomplete) {
    throw new Error('Some native chat locations could not be updated.')
  }
  return discoveredPairs ?? movedPairs
}

export type NotifyRename = (repoId: string, oldId: string, newId: string) => void

export async function finishProjectChatRelocation(
  store: RelocateProjectPathStore,
  repo: Repo,
  pending: PendingProjectChatRelocation,
  notify?: NotifyRename
): Promise<void> {
  if (!store.flushPendingOrThrowAsync || !store.setPendingProjectChatRelocation) {
    throw new Error('runtime_unavailable')
  }
  const flush = store.flushPendingOrThrowAsync.bind(store)
  const setPending = store.setPendingProjectChatRelocation.bind(store)
  const flushOptions = { drainToStableGeneration: false, trackedOnly: true }
  let recovery = pending
  // The catalog and its recovery marker must be durable before committing chat changes.
  await flush(flushOptions)
  const pairs = await rekeyRelocatedProjectChats(
    store,
    { ...repo, path: pending.fromRoot },
    pending.toRoot,
    pending.pairs,
    async (discoveredPairs) => {
      recovery = { ...pending, pairs: discoveredPairs }
      setPending(repo, recovery)
      await flush(flushOptions)
    }
  )
  setPending(repo, undefined)
  try {
    await flush(flushOptions)
  } catch (error) {
    setPending(repo, recovery)
    throw error
  }
  for (const { oldId, newId } of pairs) {
    retireAtRestCommandContext(oldId)
    retireAtRestCommandContext(newId)
    notify?.(repo.id, oldId, newId)
  }
}

export async function reconcilePendingProjectChatRelocations(
  store: RelocateProjectPathStore,
  prepareChats: () => Promise<void>
): Promise<void> {
  for (const repo of store.getRepos()) {
    const pending = repo.pendingChatRelocation
    if (!pending || !isRepoOnCatalogHost(repo) || repo.path !== pending.toRoot) {
      continue
    }
    try {
      await withProjectPathMutation(store, repo, async () => {
        const destination = await getResolvedFolderWorkspacePathStatus(
          { folderPath: pending.toRoot },
          LOCAL_EXECUTION_HOST_ID
        )
        if (!destination.exists) {
          return
        }
        const resolvedPath = await realpath(pending.toRoot)
        if (
          normalizeRuntimePathForComparison(resolvedPath) !==
          normalizeRuntimePathForComparison(pending.toRoot)
        ) {
          return
        }
        if (!isFolderRepo(repo)) {
          await assertGitDestinationMatchesRepo(repo, pending.toRoot, resolvedPath)
        }
        await prepareChats()
        await finishProjectChatRelocation(store, repo, pending)
      })
    } catch (error) {
      console.warn('[projects] could not finish pending native chat relocation', error)
    }
  }
}
