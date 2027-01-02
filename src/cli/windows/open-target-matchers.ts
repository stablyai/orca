import path from 'node:path'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import type { Repo } from '#shared/repository/repo-types'
import { normalizeTypedName } from '#shared/text/typed-name-normalization'
import type {
  ProjectWindowClaim,
  WorkspaceWindowClaim
} from '#shared/window-ownership/window-claims'
import type { RuntimeWorktreeRecord } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { foldTypedName } from '../projects/project-selector'
import { RuntimeClientError } from '../runtime/connection/types'
import type { ShownWorktree } from '#shared/rpc-contract/workspaces/worktree-rpc-results'

function normalizePathKey(rawPath: string, cwd = process.cwd()): string {
  const resolved = path.resolve(cwd, rawPath)
  if (process.platform === 'win32') {
    return resolved.replace(/[/\\]+$/, '').toLowerCase()
  }
  // Projects on Windows hosts are matched here too; elsewhere a trailing backslash is part of the name.
  return isWindowsAbsolutePathLike(rawPath) ? resolved.replace(/[/\\]+$/, '') : resolved
}

export function maybeResolveLocalPath(raw: string, cwd: string): string | null {
  if (
    raw === '.' ||
    raw === '..' ||
    raw.startsWith('./') ||
    raw.startsWith('../') ||
    raw.startsWith('~/') ||
    path.isAbsolute(raw) ||
    raw.includes('/') ||
    raw.includes('\\')
  ) {
    return normalizePathKey(raw, cwd)
  }
  return null
}

export function stripBranchPrefix(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}

export function toProjectClaim(repo: Repo): ProjectWindowClaim {
  return { kind: 'project', hostId: getRepoExecutionHostId(repo), repoId: repo.id }
}

export function toWorkspaceClaim(worktree: ShownWorktree): WorkspaceWindowClaim {
  const hostId = normalizeExecutionHostId(worktree.hostId) ?? LOCAL_EXECUTION_HOST_ID
  return {
    kind: 'workspace',
    hostId,
    workspaceKey: worktree.id,
    ...(worktree.instanceId ? { instanceId: worktree.instanceId } : {})
  }
}

function filterByHost<T>(
  items: readonly T[],
  hostFilter: ExecutionHostId | null,
  hostOf: (item: T) => ExecutionHostId
): T[] {
  return hostFilter ? items.filter((item) => hostOf(item) === hostFilter) : [...items]
}

export function matchRepos(
  repos: readonly Repo[],
  selector: string,
  cwd: string,
  hostFilter: ExecutionHostId | null
): Repo[] {
  const candidates = filterByHost(
    repos.filter((repo) => projectGroupIdFromRepoId(repo.id) === null),
    hostFilter,
    getRepoExecutionHostId
  )
  const stripped = selector.startsWith('name:')
    ? selector.slice('name:'.length)
    : selector.startsWith('path:')
      ? selector.slice('path:'.length)
      : selector.startsWith('id:')
        ? selector.slice('id:'.length)
        : selector

  if (selector.startsWith('id:')) {
    return candidates.filter((repo) => repo.id === stripped)
  }
  if (selector.startsWith('path:')) {
    const targetPath = normalizePathKey(stripped, cwd)
    return candidates.filter((repo) => normalizePathKey(repo.path) === targetPath)
  }
  const byId = candidates.filter((repo) => repo.id === stripped)
  if (byId.length > 0) {
    return byId
  }
  const resolvedPath = maybeResolveLocalPath(stripped, cwd)
  if (resolvedPath) {
    const byPath = candidates.filter((repo) => normalizePathKey(repo.path) === resolvedPath)
    if (byPath.length > 0) {
      return byPath
    }
  }
  const normalized = normalizeTypedName(stripped)
  const exact = candidates.filter(
    (repo) =>
      normalizeTypedName(repo.displayName) === normalized ||
      normalizeTypedName(path.basename(repo.path)) === normalized
  )
  if (exact.length > 0) {
    return exact
  }
  const folded = foldTypedName(stripped)
  return candidates.filter(
    (repo) =>
      foldTypedName(repo.displayName) === folded ||
      foldTypedName(path.basename(repo.path)) === folded
  )
}

export function matchWorktrees(
  worktrees: readonly RuntimeWorktreeRecord[],
  selector: string,
  cwd: string,
  hostFilter: ExecutionHostId | null
): RuntimeWorktreeRecord[] {
  const candidates = filterByHost(
    worktrees.filter((wt) => !wt.isArchived),
    hostFilter,
    (wt) => normalizeExecutionHostId(wt.hostId) ?? LOCAL_EXECUTION_HOST_ID
  )
  if (selector.startsWith('branch:')) {
    const branch = stripBranchPrefix(selector.slice('branch:'.length))
    return candidates.filter((wt) => stripBranchPrefix(wt.branch) === branch)
  }
  if (selector.startsWith('id:')) {
    const id = selector.slice('id:'.length)
    return candidates.filter((wt) => wt.id === id || wt.instanceId === id)
  }
  if (selector.startsWith('path:')) {
    const targetPath = normalizePathKey(selector.slice('path:'.length), cwd)
    return candidates.filter((wt) => normalizePathKey(wt.path) === targetPath)
  }
  const byId = candidates.filter((wt) => wt.id === selector || wt.instanceId === selector)
  if (byId.length > 0) {
    return byId
  }
  const resolvedPath = maybeResolveLocalPath(selector, cwd)
  if (resolvedPath) {
    const byPath = candidates.filter((wt) => normalizePathKey(wt.path) === resolvedPath)
    if (byPath.length > 0) {
      return byPath
    }
  }
  const normalized = normalizeTypedName(selector)
  const byBranch = candidates.filter(
    (wt) =>
      stripBranchPrefix(wt.branch) === selector ||
      normalizeTypedName(stripBranchPrefix(wt.branch)) === normalized
  )
  if (byBranch.length > 0) {
    return byBranch
  }
  const byDisplayName = candidates.filter((wt) => normalizeTypedName(wt.displayName) === normalized)
  if (byDisplayName.length > 0) {
    return byDisplayName
  }
  const folded = foldTypedName(selector)
  const byFoldedBranch = candidates.filter(
    (wt) => foldTypedName(stripBranchPrefix(wt.branch)) === folded
  )
  if (byFoldedBranch.length > 0) {
    return byFoldedBranch
  }
  return candidates.filter((wt) => foldTypedName(wt.displayName) === folded)
}

export function throwAmbiguousRepos(selector: string, matches: readonly Repo[]): never {
  throw new RuntimeClientError(
    'invalid_argument',
    `Ambiguous project "${selector}": matched ${matches.length} projects. Pass --host or the project id.`,
    {
      matches: matches.map((repo) => ({
        id: repo.id,
        name: repo.displayName,
        hostId: getRepoExecutionHostId(repo),
        path: repo.path
      }))
    }
  )
}

export function throwAmbiguousWorktrees(
  selector: string,
  matches: readonly RuntimeWorktreeRecord[]
): never {
  throw new RuntimeClientError(
    'invalid_argument',
    `Ambiguous workspace "${selector}": matched ${matches.length} workspaces. Pass a full id or path selector.`,
    {
      matches: matches.map((wt) => ({
        id: wt.id,
        branch: stripBranchPrefix(wt.branch),
        displayName: wt.displayName,
        hostId: normalizeExecutionHostId(wt.hostId) ?? LOCAL_EXECUTION_HOST_ID,
        path: wt.path
      }))
    }
  )
}
