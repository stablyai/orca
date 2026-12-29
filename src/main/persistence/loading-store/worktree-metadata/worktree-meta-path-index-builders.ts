import { isAbsolute, resolve } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { comparableLocalPath } from '../../../filesystem/comparable-local-path'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { collectStrictAncestorPaths } from '#shared/file-access/strict-ancestor-paths'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import {
  splitWorktreeId,
  splitWorktreeIdForFilesystem,
  type ParsedWorktreeId
} from '#shared/worktree/id'
type Metadata = Record<string, WorktreeMeta>
export type TaskFolderRoots = { roots: readonly string[]; rootSet: ReadonlySet<string> }
type CatalogEntry = { id: string; ordinal: number }
export type RepoPaths = {
  exact: Map<string, CatalogEntry[]>
  descendants: Map<string, CatalogEntry[]>
}

export function pushToMapArray<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key)
  if (list) {
    list.push(value)
  } else {
    map.set(key, [value])
  }
}

export function indexLocalPaths(meta: Metadata): Map<string, Set<string>> {
  const paths = new Map<string, Set<string>>()
  for (const id of Object.keys(meta)) {
    const parsed = splitWorktreeId(id)
    if (!parsed) {
      continue
    }
    const key = comparableLocalPath(parsed.worktreePath)
    const repos = paths.get(key)
    if (repos) {
      repos.add(parsed.repoId)
    } else {
      paths.set(key, new Set([parsed.repoId]))
    }
  }
  return paths
}

export function collectLocalTaskFolderRoots(meta: Metadata): string[] {
  const roots: string[] = []
  for (const { hostId, taskFolderRoot } of Object.values(meta)) {
    if (
      (!hostId || hostId === LOCAL_EXECUTION_HOST_ID) &&
      taskFolderRoot &&
      isAbsolute(taskFolderRoot)
    ) {
      roots.push(resolve(taskFolderRoot))
    }
  }
  return roots
}

export function indexTaskFolderRoots(meta: Metadata): TaskFolderRoots {
  const roots = collectLocalTaskFolderRoots(meta)
  return { roots, rootSet: new Set(roots) }
}

export function indexCatalogPaths(meta: Metadata): Map<string, RepoPaths> {
  const repos = new Map<string, RepoPaths>()
  for (const [ordinal, id] of Object.keys(meta).entries()) {
    const parsed = splitWorktreeIdForFilesystem(id)
    if (!parsed?.repoId || !parsed.worktreePath) {
      continue
    }
    let paths = repos.get(parsed.repoId)
    if (!paths) {
      paths = { exact: new Map(), descendants: new Map() }
      repos.set(parsed.repoId, paths)
    }
    const key = normalizeRuntimePathForComparison(parsed.worktreePath)
    const entry = { id, ordinal }
    pushToMapArray(paths.exact, key, entry)
    for (const ancestor of collectStrictAncestorPaths(key)) {
      pushToMapArray(paths.descendants, ancestor, entry)
    }
  }
  return repos
}

export function catalogMatches(
  repos: Map<string, RepoPaths>,
  target: ParsedWorktreeId,
  taskFolderRoot?: string
): string[] {
  const paths = repos.get(target.repoId)
  if (!paths && !taskFolderRoot) {
    return []
  }
  const key = normalizeRuntimePathForComparison(target.worktreePath)
  const hits = new Set(paths?.descendants.get(key))
  for (const path of [key, ...collectStrictAncestorPaths(key)]) {
    for (const entry of paths?.exact.get(path) ?? []) {
      hits.add(entry)
    }
  }
  if (taskFolderRoot) {
    // A sibling checkout from another repo can own a cwd under the Task Folder.
    const root = normalizeRuntimePathForComparison(taskFolderRoot)
    for (const repo of repos.values()) {
      for (const entry of repo.descendants.get(root) ?? []) {
        hits.add(entry)
      }
      for (const entry of repo.exact.get(root) ?? []) {
        hits.add(entry)
      }
    }
  }
  return Array.from(hits)
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((entry) => entry.id)
}
