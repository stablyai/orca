import {
  getRuntimePathBasename,
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison,
  resolveRuntimePath
} from '#shared/file-access/cross-platform-path'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { resolveConfiguredWorktreeBasePaths } from '#shared/worktree/paths/configured-worktree-base-path'
import { buildKnownOrcaWorkspaceLayouts } from '#shared/worktree/visibility/ownership'
import type { SessionSearchScopeCatalog } from './session-search-scope-catalog'
import { historyPathClaimed } from '#shared/ai-vault/scanning/ai-vault-prior-worktree-paths'
import { registeredSessionRoots } from '../../persistence/loading-store/worktree-metadata/session-history-claimed-paths'

type ScopeRepo = SessionSearchScopeCatalog['repos'][number]

export class ScopePathSet {
  private readonly entries = new Map<string, string>()
  private registeredRoots?: Set<string>

  addHistoryPath(path: string, catalog: SessionSearchScopeCatalog, explicit: boolean): void {
    this.registeredRoots ??= registeredSessionRoots(catalog)
    if (!historyPathClaimed(this.registeredRoots, path, explicit)) {
      this.add(path)
    }
  }

  add(value: string | null | undefined): void {
    const trimmed = value?.trim()
    if (!trimmed || !isRuntimePathAbsolute(trimmed)) {
      return
    }
    const key = normalizeRuntimePathForComparison(trimmed)
    if (!this.entries.has(key)) {
      this.entries.set(key, trimmed)
    }
  }

  // Prefix matching makes contained paths redundant SQL ranges.
  folded(): string[] {
    const paths: string[] = []
    for (const [key, path] of this.entries) {
      if (!this.hasListedAncestor(key)) {
        paths.push(path)
      }
    }
    return paths
  }

  // Probe the path's own prefixes; comparing every pair of roots is quadratic in a large folder group.
  private hasListedAncestor(key: string): boolean {
    for (let slash = key.indexOf('/'); slash !== -1; slash = key.indexOf('/', slash + 1)) {
      if (this.entries.has(key.slice(0, slash))) {
        return true
      }
      // Filesystem and drive roots keep their slash.
      const root = key.slice(0, slash + 1)
      if (root !== key && (root === '/' || /^[a-z]:\/$/i.test(root)) && this.entries.has(root)) {
        return true
      }
    }
    return false
  }
}

/** Flat global roots belong to all projects; only repo-specific directories can narrow scope. */
export function managedWorktreeDirectories(
  repo: ScopeRepo,
  settings: SessionSearchScopeCatalog['settings']
): string[] {
  if (isFolderRepo(repo)) {
    return []
  }
  const configured = new Set(
    resolveConfiguredWorktreeBasePaths(repo).map(normalizeRuntimePathForComparison)
  )
  const repoName = getRuntimePathBasename(repo.path).replace(/\.git$/, '')
  const directories: string[] = []
  for (const layout of buildKnownOrcaWorkspaceLayouts(settings, repo)) {
    if (configured.has(normalizeRuntimePathForComparison(layout.path))) {
      directories.push(layout.path)
    } else if (layout.nestWorkspaces && repoName) {
      directories.push(resolveRuntimePath(layout.path, repoName))
    }
  }
  return directories
}
