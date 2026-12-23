import {
  catalogMatches,
  indexCatalogPaths,
  indexLocalPaths,
  indexTaskFolderRoots,
  pushToMapArray,
  type RepoPaths,
  type TaskFolderRoots
} from './worktree-meta-path-index-builders'
export { collectLocalTaskFolderRoots } from './worktree-meta-path-index-builders'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { WORKTREE_ID_SEPARATOR } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import {
  FOLDER_WORKSPACE_INSTANCE_SEPARATOR,
  getRepoIdFromWorktreeId,
  type ParsedWorktreeId
} from '../../../../shared/worktree/id'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'

type WorktreeMetaStructureIndex = {
  readonly folderInstancesByRoot: Map<string, string[]>
  readonly worktreeIdsByRepoPrefix: Map<string, string[]>
  readonly normalizedWorktreeIdsByRepoId: Map<string, string[]>
}

export type WorktreeIdentityAliasesIndex = {
  readonly byHostId: Map<string, string[]>
  readonly byHostRepoPrefix: Map<string, string[]>
  readonly byWorktreeId: Map<string, string[]>
  readonly worktreeIdsByRepoId: Map<string, string[]>
}

export type SingleTargetWorktreeAlias = {
  readonly worktreeId: string
  readonly executionHostId: string
  readonly identityKey: string
}

const trackedRecords = new WeakSet<Record<string, WorktreeMeta>>()
const cacheByMeta = new WeakMap<Record<string, WorktreeMeta>, WorktreeMetaStructureIndex>()

const trackedAliasRecords = new WeakSet<Record<string, string[]>>()
const cacheByAliases = new WeakMap<Record<string, string[]>, WorktreeIdentityAliasesIndex>()
const singleTargetAliasesByRecord = new WeakMap<
  Record<string, string[]>,
  readonly SingleTargetWorktreeAlias[]
>()

export function trackIndexedWorktreeMetaRecord(worktreeMeta: Record<string, WorktreeMeta>): void {
  trackedRecords.add(worktreeMeta)
}

export function invalidateWorktreeMetaStructureIndex(
  worktreeMeta: Record<string, WorktreeMeta>
): void {
  trackedRecords.add(worktreeMeta)
  cacheByMeta.delete(worktreeMeta)
  invalidateLocalTaskFolderRootsIndex(worktreeMeta)
  comparableLocalPathIndexByMeta.delete(worktreeMeta)
  workspaceCatalogPathIndexByMeta.delete(worktreeMeta)
}

export function trackIndexedWorktreeMetaState(state: {
  worktreeMeta: Record<string, WorktreeMeta>
  worktreeIdentityAliases?: Record<string, string[]>
}): void {
  trackIndexedWorktreeMetaRecord(state.worktreeMeta)
  trackIndexedWorktreeIdentityAliasesRecord(state.worktreeIdentityAliases)
}

export function trackIndexedWorktreeIdentityAliasesRecord(
  aliases: Record<string, string[]> | undefined
): void {
  if (aliases) {
    trackedAliasRecords.add(aliases)
  }
}

export function invalidateWorktreeIdentityAliasesIndex(
  aliases: Record<string, string[]> | undefined
): void {
  if (aliases) {
    trackedAliasRecords.add(aliases)
    cacheByAliases.delete(aliases)
    singleTargetAliasesByRecord.delete(aliases)
  }
}

export function getTrackedSingleTargetWorktreeAliases(
  aliases: Record<string, string[]> | undefined
): readonly SingleTargetWorktreeAlias[] | null {
  if (!aliases || !trackedAliasRecords.has(aliases)) {
    return null
  }
  const cached = singleTargetAliasesByRecord.get(aliases)
  if (cached) {
    return cached
  }
  const parsed: SingleTargetWorktreeAlias[] = []
  for (const [alias, identityKeys] of Object.entries(aliases)) {
    if (!Array.isArray(identityKeys) || identityKeys.length !== 1) {
      continue
    }
    const identityKey = identityKeys[0]
    const executionHostId = getExecutionHostIdFromWorktreeHostIdentity(alias)
    if (typeof identityKey !== 'string' || !executionHostId) {
      continue
    }
    parsed.push({
      worktreeId: getWorktreeIdFromHostIdentity(alias),
      executionHostId,
      identityKey
    })
  }
  singleTargetAliasesByRecord.set(aliases, parsed)
  return parsed
}

function getWorktreeMetaStructureIndex(
  worktreeMeta: Record<string, WorktreeMeta>
): WorktreeMetaStructureIndex {
  const cached = cacheByMeta.get(worktreeMeta)
  if (cached) {
    return cached
  }
  const folderInstancesByRoot = new Map<string, string[]>()
  const worktreeIdsByRepoPrefix = new Map<string, string[]>()
  const normalizedWorktreeIdsByRepoId = new Map<string, string[]>()
  for (const worktreeId in worktreeMeta) {
    if (!Object.hasOwn(worktreeMeta, worktreeId)) {
      continue
    }
    // Index every separator occurrence so folder roots containing `::workspace:` keep their instances.
    let idx = worktreeId.indexOf(FOLDER_WORKSPACE_INSTANCE_SEPARATOR)
    while (idx !== -1) {
      if (idx > 0) {
        pushToMapArray(folderInstancesByRoot, worktreeId.slice(0, idx), worktreeId)
      }
      idx = worktreeId.indexOf(FOLDER_WORKSPACE_INSTANCE_SEPARATOR, idx + 1)
    }
    // Index every `::` prefix so repoIds (even if containing `::`) match `startsWith(repoId + '::')`.
    let sep = worktreeId.indexOf(WORKTREE_ID_SEPARATOR)
    while (sep !== -1) {
      if (sep > 0) {
        pushToMapArray(worktreeIdsByRepoPrefix, worktreeId.slice(0, sep), worktreeId)
      }
      sep = worktreeId.indexOf(WORKTREE_ID_SEPARATOR, sep + WORKTREE_ID_SEPARATOR.length)
    }
    const normalized = isWorktreeHostIdentity(worktreeId)
      ? getWorktreeIdFromHostIdentity(worktreeId)
      : worktreeId
    const repoId = getRepoIdFromWorktreeId(normalized)
    if (repoId) {
      pushToMapArray(normalizedWorktreeIdsByRepoId, repoId, normalized)
    }
  }
  const index: WorktreeMetaStructureIndex = {
    folderInstancesByRoot,
    worktreeIdsByRepoPrefix,
    normalizedWorktreeIdsByRepoId
  }
  cacheByMeta.set(worktreeMeta, index)
  return index
}

function buildWorktreeIdentityAliasesIndex(
  aliases: Record<string, string[]>
): WorktreeIdentityAliasesIndex {
  const byHostId = new Map<string, string[]>()
  const byHostRepoPrefix = new Map<string, string[]>()
  const byWorktreeId = new Map<string, string[]>()
  const worktreeIdsByRepoId = new Map<string, string[]>()
  for (const alias in aliases) {
    if (!Object.hasOwn(aliases, alias)) {
      continue
    }
    pushToMapArray(byWorktreeId, alias, alias)
    const pipe = alias.indexOf('|')
    const worktreeId = pipe !== -1 ? alias.slice(pipe + 1) : alias
    if (pipe !== -1) {
      const hostId = alias.slice(0, pipe)
      pushToMapArray(byHostId, hostId, alias)
      if (worktreeId !== alias) {
        pushToMapArray(byWorktreeId, worktreeId, alias)
      }
      let sep = alias.indexOf(WORKTREE_ID_SEPARATOR, pipe + 1)
      while (sep !== -1) {
        if (sep > pipe + 1) {
          pushToMapArray(byHostRepoPrefix, alias.slice(0, sep), alias)
        }
        sep = alias.indexOf(WORKTREE_ID_SEPARATOR, sep + WORKTREE_ID_SEPARATOR.length)
      }
    }
    const normalizedWorktreeId = isWorktreeHostIdentity(alias)
      ? getWorktreeIdFromHostIdentity(alias)
      : alias
    const repoId = getRepoIdFromWorktreeId(normalizedWorktreeId)
    if (repoId) {
      pushToMapArray(worktreeIdsByRepoId, repoId, normalizedWorktreeId)
    }
  }
  return { byHostId, byHostRepoPrefix, byWorktreeId, worktreeIdsByRepoId }
}

/** Returns indexed folder instance IDs for Store-tracked metadata records, or null for untracked mocks. */
export function getIndexedFolderWorkspaceInstanceIds(
  worktreeMeta: Record<string, WorktreeMeta>,
  rootId: string
): readonly string[] | null {
  return trackedRecords.has(worktreeMeta)
    ? (getWorktreeMetaStructureIndex(worktreeMeta).folderInstancesByRoot.get(rootId) ?? [])
    : null
}

/** Returns indexed worktree IDs matching `worktreeId.startsWith(repoId + '::')` for Store-tracked metadata records, or null for untracked mocks. */
export function getIndexedWorktreeMetaIdsForRepoPrefix(
  worktreeMeta: Record<string, WorktreeMeta>,
  repoId: string
): readonly string[] | null {
  return trackedRecords.has(worktreeMeta)
    ? (getWorktreeMetaStructureIndex(worktreeMeta).worktreeIdsByRepoPrefix.get(repoId) ?? [])
    : null
}

/** Returns host-unqualified worktree IDs grouped by `getRepoIdFromWorktreeId` for Store-tracked metadata records, or null for untracked mocks. */
export function getIndexedWorktreeMetaIdsByRepoId(
  worktreeMeta: Record<string, WorktreeMeta>,
  repoId: string
): readonly string[] | null {
  return trackedRecords.has(worktreeMeta)
    ? (getWorktreeMetaStructureIndex(worktreeMeta).normalizedWorktreeIdsByRepoId.get(repoId) ?? [])
    : null
}

/** Returns indexed lookup maps for Store-tracked `worktreeIdentityAliases` records, or null for untracked mocks. */
export function getIndexedWorktreeIdentityAliases(
  aliases: Record<string, string[]> | undefined
): WorktreeIdentityAliasesIndex | null {
  if (!aliases || !trackedAliasRecords.has(aliases)) {
    return null
  }
  const cached = cacheByAliases.get(aliases)
  if (cached) {
    return cached
  }
  const built = buildWorktreeIdentityAliasesIndex(aliases)
  cacheByAliases.set(aliases, built)
  return built
}

type Metadata = Record<string, WorktreeMeta>
type PathIndex<T> = WeakMap<Metadata, { platform: NodeJS.Platform; cwd: string; value: T }>
const comparableLocalPathIndexByMeta: PathIndex<Map<string, Set<string>>> = new WeakMap()
const localTaskFolderRootsIndexByMeta: PathIndex<TaskFolderRoots> = new WeakMap()
const workspaceCatalogPathIndexByMeta: PathIndex<Map<string, RepoPaths>> = new WeakMap()
const noRepos: ReadonlySet<string> = new Set()

function readPathIndex<T>(
  meta: Metadata,
  cache: PathIndex<T>,
  build: (meta: Metadata) => T
): T | null {
  if (!trackedRecords.has(meta)) {
    return null
  }
  const platform = process.platform
  const cwd = process.cwd()
  const cached = cache.get(meta)
  if (cached?.platform === platform && cached.cwd === cwd) {
    return cached.value
  }
  const value = build(meta)
  cache.set(meta, { platform, cwd, value })
  return value
}

export function getIndexedWorktreeRepoIdsByComparableLocalPath(
  meta: Metadata,
  comparablePath: string
): ReadonlySet<string> | null {
  const paths = readPathIndex(meta, comparableLocalPathIndexByMeta, indexLocalPaths)
  return paths ? (paths.get(comparablePath) ?? noRepos) : null
}

export function getIndexedLocalTaskFolderRoots(meta: Metadata): TaskFolderRoots | null {
  return readPathIndex(meta, localTaskFolderRootsIndexByMeta, indexTaskFolderRoots)
}

export function invalidateLocalTaskFolderRootsIndex(meta: Metadata): void {
  localTaskFolderRootsIndexByMeta.delete(meta)
}

export function getIndexedCatalogWorktreeIds(
  meta: Metadata,
  target: ParsedWorktreeId
): string[] | null {
  const repos = readPathIndex(meta, workspaceCatalogPathIndexByMeta, indexCatalogPaths)
  return repos ? catalogMatches(repos, target) : null
}
