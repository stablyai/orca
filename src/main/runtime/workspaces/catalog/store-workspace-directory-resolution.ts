import {
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  repoCatalogCoversWorktree,
  worktreeIdentityKey,
  type ParsedWorktreeId
} from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { readScopedRepoOwners, type ScopedWorktreeReads } from './scoped-worktree-row-resolution'

const AMBIGUOUS_TASK_FOLDER_ROOT = Symbol('ambiguous_task_folder_root')
type IndexedTaskFolderRoot = string | typeof AMBIGUOUS_TASK_FOLDER_ROOT

type TaskFolderRootIndex = {
  byKey: Map<string, IndexedTaskFolderRoot>
  anyByIdentity: Set<string>
  scannedHosts: Set<ExecutionHostId>
}

export type StoreWorkspaceDirectoryReader = {
  resolveParsedWorktree: (workspaceId: string, parsed: ParsedWorktreeId) => string | null
}

function validExecutionHostId(
  row: Pick<Repo, 'connectionId' | 'executionHostId'>
): ExecutionHostId | null {
  if (row.executionHostId?.trim()) {
    return normalizeExecutionHostId(row.executionHostId)
  }
  return getRepoExecutionHostId(row)
}

function recordTaskFolderRoot(
  index: TaskFolderRootIndex,
  key: string,
  identity: string,
  root: string
): void {
  index.anyByIdentity.add(identity)
  const prev = index.byKey.get(key)
  if (prev === undefined) {
    index.byKey.set(key, root)
  } else if (prev !== root) {
    index.byKey.set(key, AMBIGUOUS_TASK_FOLDER_ROOT)
  }
}

/** Read worktree directories (honoring TaskFolder roots) directly from store registrations and metadata without cold Git scans. */
export function createStoreWorkspaceDirectoryReader(
  getStore: () => RuntimeStore,
  initialStore: RuntimeStore | null | undefined,
  scopedReads: ScopedWorktreeReads
): StoreWorkspaceDirectoryReader {
  const getRepoRegistrations = initialStore?.getRepoRegistrations?.bind(initialStore)
  const getRepoForHost = initialStore?.getRepoForHost?.bind(initialStore)
  let taskFolderIndex: TaskFolderRootIndex | undefined
  let legacyMetaSnapshot: Record<string, WorktreeMeta> | undefined

  const getLegacyMeta = (store: RuntimeStore): Record<string, WorktreeMeta> =>
    (legacyMetaSnapshot ??= store.getAllWorktreeMeta() ?? {})

  const getRepoRowsFor = (store: RuntimeStore, repoId: string): readonly Repo[] => {
    if (getRepoRegistrations && getRepoForHost && store === initialStore) {
      const registrations = getRepoRegistrations(repoId)
      const seenHosts = new Set<ExecutionHostId>()
      const rows: Repo[] = []
      for (const registration of registrations) {
        const hostId = validExecutionHostId(registration)
        if (!hostId || seenHosts.has(hostId)) {
          throw new Error('worktree_execution_host_unresolved')
        }
        seenHosts.add(hostId)
        const repo = getRepoForHost(repoId, hostId)
        if (!repo) {
          throw new Error('worktree_execution_host_unresolved')
        }
        rows.push(repo)
      }
      return rows
    }
    const rows = readScopedRepoOwners(store, scopedReads).rowsFor(repoId)
    for (const repo of rows) {
      if (!validExecutionHostId(repo)) {
        throw new Error('worktree_execution_host_unresolved')
      }
    }
    return rows
  }

  const getTaskFolderIndex = (
    store: RuntimeStore,
    hostId?: ExecutionHostId
  ): TaskFolderRootIndex => {
    if (!taskFolderIndex) {
      taskFolderIndex = { byKey: new Map(), anyByIdentity: new Set(), scannedHosts: new Set() }
      const legacyMeta = getLegacyMeta(store)
      if (store.listAllWorktreeMetaEntries) {
        for (const entry of store.listAllWorktreeMetaEntries()) {
          const root = entry.meta?.taskFolderRoot?.trim()
          if (!root) {
            continue
          }
          const identity = worktreeIdentityKey(entry.worktreeId)
          // Legacy hostless rows receive a synthetic local hostId in listAllWorktreeMetaEntries; keep them hostless.
          const isUnhostedLegacy = !entry.meta.hostId && legacyMeta[entry.worktreeId] === entry.meta
          const key = isUnhostedLegacy ? `\0${identity}` : `${entry.hostId}\0${identity}`
          recordTaskFolderRoot(taskFolderIndex, key, identity, root)
        }
      } else {
        for (const entryWorktreeId in legacyMeta) {
          if (!Object.hasOwn(legacyMeta, entryWorktreeId)) {
            continue
          }
          const meta = legacyMeta[entryWorktreeId]
          const root = meta?.taskFolderRoot?.trim()
          if (!root) {
            continue
          }
          const identity = worktreeIdentityKey(entryWorktreeId)
          const key = meta.hostId ? `${meta.hostId}\0${identity}` : `\0${identity}`
          recordTaskFolderRoot(taskFolderIndex, key, identity, root)
        }
      }
    }
    if (
      hostId &&
      !store.listAllWorktreeMetaEntries &&
      store.getAllWorktreeMetaForHost &&
      !taskFolderIndex.scannedHosts.has(hostId)
    ) {
      taskFolderIndex.scannedHosts.add(hostId)
      const legacyMeta = getLegacyMeta(store)
      const hostMeta = store.getAllWorktreeMetaForHost(hostId)
      for (const entryWorktreeId in hostMeta) {
        if (!Object.hasOwn(hostMeta, entryWorktreeId)) {
          continue
        }
        const meta = hostMeta[entryWorktreeId]
        const root = meta?.taskFolderRoot?.trim()
        if (!root || (!meta.hostId && legacyMeta[entryWorktreeId] === meta)) {
          continue
        }
        const identity = worktreeIdentityKey(entryWorktreeId)
        recordTaskFolderRoot(taskFolderIndex, `${hostId}\0${identity}`, identity, root)
      }
    }
    return taskFolderIndex
  }

  // Read-only exact lookup: never calls mutating getWorktreeMetaForHost.
  const readOwnedExactMeta = (
    store: RuntimeStore,
    workspaceId: string,
    hostId: ExecutionHostId,
    ownerCount: number
  ): WorktreeMeta | undefined => {
    if (store.peekWorktreeMetaForHost) {
      const peeked = store.peekWorktreeMetaForHost(workspaceId, hostId)
      if (!peeked) {
        return undefined
      }
      if (ownerCount === 1 || peeked.hostId === hostId) {
        return peeked
      }
      // On multi-host twins, peekWorktreeMetaForHost returns hostless legacy rows for every host; reject them here.
      if (!peeked.hostId && getLegacyMeta(store)[workspaceId] === peeked) {
        if (peeked.taskFolderRoot?.trim()) {
          throw new Error('worktree_execution_host_unresolved')
        }
        return undefined
      }
      return peeked
    }
    const row = store.getWorktreeMeta(workspaceId)
    if (!row) {
      return undefined
    }
    if (ownerCount === 1 || row.hostId === hostId) {
      return row
    }
    if (!row.hostId && row.taskFolderRoot?.trim()) {
      throw new Error('worktree_execution_host_unresolved')
    }
    return undefined
  }

  const readTaskFolderRoot = (
    store: RuntimeStore,
    workspaceId: string,
    hostId: ExecutionHostId,
    ownerCount: number,
    exact?: WorktreeMeta
  ): string | null => {
    const exactRoot = exact?.taskFolderRoot?.trim()
    if (exactRoot) {
      return exactRoot
    }
    const index = getTaskFolderIndex(store, hostId)
    if (index.byKey.size === 0) {
      return null
    }
    const identity = worktreeIdentityKey(workspaceId)
    const hostMatch = index.byKey.get(`${hostId}\0${identity}`)
    if (hostMatch === AMBIGUOUS_TASK_FOLDER_ROOT) {
      throw new Error('worktree_execution_host_unresolved')
    }
    if (hostMatch) {
      return hostMatch
    }
    const unhostedMatch = index.byKey.get(`\0${identity}`)
    if (unhostedMatch !== undefined) {
      if (ownerCount > 1 || unhostedMatch === AMBIGUOUS_TASK_FOLDER_ROOT) {
        throw new Error('worktree_execution_host_unresolved')
      }
      return unhostedMatch
    }
    return null
  }

  const resolvedDirectoryForRepo = (
    repo: Repo,
    workspaceId: string,
    parsed: ParsedWorktreeId,
    taskFolderRoot: string | null
  ): string =>
    taskFolderRoot ||
    (isFolderRepo(repo) && repoCatalogCoversWorktree(repo, workspaceId)
      ? repo.path
      : parsed.worktreePath)

  return {
    resolveParsedWorktree(workspaceId, parsed) {
      const store = getStore()
      const owners = getRepoRowsFor(store, parsed.repoId)
      if (owners.length === 0) {
        return null
      }
      if (owners.length === 1) {
        const repo = owners[0]!
        const hostId = getRepoExecutionHostId(repo)
        const exact = readOwnedExactMeta(store, workspaceId, hostId, 1)
        const taskFolderRoot = readTaskFolderRoot(store, workspaceId, hostId, 1, exact)
        return resolvedDirectoryForRepo(repo, workspaceId, parsed, taskFolderRoot)
      }
      // Same repo id on multiple hosts: fail closed on any ambiguity that could drop taskFolderRoot or folder path.
      let matchedDir: string | null = null
      for (const repo of owners) {
        const hostId = getRepoExecutionHostId(repo)
        const exact = readOwnedExactMeta(store, workspaceId, hostId, owners.length)
        const taskFolderRoot = readTaskFolderRoot(store, workspaceId, hostId, owners.length, exact)
        if (!exact && !taskFolderRoot) {
          continue
        }
        if (matchedDir !== null) {
          throw new Error('worktree_execution_host_unresolved')
        }
        matchedDir = resolvedDirectoryForRepo(repo, workspaceId, parsed, taskFolderRoot)
      }
      if (matchedDir !== null) {
        return matchedDir
      }
      const identity = worktreeIdentityKey(workspaceId)
      if (
        owners.some((repo) => isFolderRepo(repo)) ||
        getTaskFolderIndex(store).anyByIdentity.has(identity)
      ) {
        throw new Error('worktree_execution_host_unresolved')
      }
      return parsed.worktreePath
    }
  }
}
