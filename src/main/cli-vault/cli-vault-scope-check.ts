import { app } from 'electron'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { VaultScope } from '../../shared/agent-secrets/vault-scope'
import type { CliVaultEntry } from '../../shared/cli-vault/cli-vault-types'
import type { Project } from '../../shared/project/project-types'
import {
  normalizeMatchPath,
  normalizeSecretPathScope
} from '../../shared/project/secrets/secret-scope-matching'
import { getBrowserPasswordVaultProfileDirectory } from '../browser-passwords/browser-password-vault-directory'
import { hasProfileStateAuthorityMarker } from '../persistence/profile-state/database/profile-state-authority-marker'
import { hasProfileStateDatabaseFiles } from '../persistence/profile-state/database/profile-state-storage-classification'
import { readProfileStateParsedSnapshot } from '../persistence/profile-state/documents/profile-state-documents'
import Database from '../sqlite/sync-database'
import { projectRootsOf } from './project-secrets-project-match'

let liveProjectsProvider: (() => readonly Project[]) | null = null

export function setCliVaultLiveProjectsProvider(provider: (() => readonly Project[]) | null): void {
  liveProjectsProvider = provider
}

export function loadLocalProjectsFallback(): readonly Project[] {
  if (liveProjectsProvider) {
    return liveProjectsProvider()
  }
  try {
    const dir = getBrowserPasswordVaultProfileDirectory() ?? app.getPath('userData')
    const dbPath = join(dir, 'profile-state.db')
    // Never fall back to stale orca-data.json when SQLite is authoritative for this profile.
    if (hasProfileStateDatabaseFiles(dbPath) || hasProfileStateAuthorityMarker(dbPath)) {
      const db = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 1000 })
      try {
        const snapshot = readProfileStateParsedSnapshot(db)
        const projects = snapshot.state.projects
        return Array.isArray(projects) ? (projects as Project[]) : []
      } finally {
        db.close()
      }
    }
    const raw = readFileSync(join(dir, 'orca-data.json'), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      Array.isArray((parsed as { projects?: unknown }).projects)
    ) {
      return (parsed as { projects: Project[] }).projects
    }
  } catch {
    // Fail closed when projects cannot be loaded for scoped profiles.
  }
  return []
}

function isCaseInsensitivePlatform(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' || platform === 'darwin'
}

function resolveCanonicalPath(targetPath: string): string | null {
  try {
    return realpathSync(targetPath)
  } catch {
    return null
  }
}

function normalizeComparablePath(p: string, caseInsensitive: boolean): string {
  const norm = normalizeMatchPath(p)
  return caseInsensitive ? norm.toLowerCase() : norm
}

function isPathEqualOrDescendant(
  candidate: string,
  root: string,
  caseInsensitive: boolean
): boolean {
  const c = normalizeComparablePath(candidate, caseInsensitive)
  const r = normalizeComparablePath(root, caseInsensitive)
  const prefix = r.endsWith('/') ? r : `${r}/`
  return c === r || c.startsWith(prefix)
}

type VerifiedLinkedWorktree = {
  worktreeRoot: string
  owningRepoRoots: string[]
}

/**
 * Resolves a verified git linked worktree enclosing `resolvedCwd`. Requires the owning
 * repo's `<gitdir>/gitdir` back-pointer to match `<worktreeRoot>/.git` so arbitrary
 * directories cannot spoof membership in a project.
 */
function resolveVerifiedLinkedWorktree(
  resolvedCwd: string,
  caseInsensitive: boolean
): VerifiedLinkedWorktree | null {
  let dir = resolvedCwd
  while (true) {
    try {
      const gitPath = join(dir, '.git')
      const st = statSync(gitPath)
      if (st.isDirectory()) {
        return null
      }
      if (st.isFile()) {
        const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitPath, 'utf8'))
        if (!match?.[1]) {
          return null
        }
        const gitDir = resolveCanonicalPath(resolve(dir, match[1].trim()))
        if (!gitDir) {
          return null
        }
        const backRaw = readFileSync(join(gitDir, 'gitdir'), 'utf8').trim()
        const backGitFile = backRaw ? resolveCanonicalPath(resolve(gitDir, backRaw)) : null
        const canonicalGitFile = resolveCanonicalPath(gitPath)
        if (
          !backGitFile ||
          !canonicalGitFile ||
          normalizeComparablePath(backGitFile, caseInsensitive) !==
            normalizeComparablePath(canonicalGitFile, caseInsensitive)
        ) {
          return null
        }
        let rawCommon: string | null = null
        try {
          const commonRel = readFileSync(join(gitDir, 'commondir'), 'utf8').trim()
          if (commonRel) {
            rawCommon = resolve(gitDir, commonRel)
          }
        } catch {
          if (basename(dirname(gitDir)) === 'worktrees') {
            rawCommon = dirname(dirname(gitDir))
          }
        }
        const commonGitDir = rawCommon ? resolveCanonicalPath(rawCommon) : null
        if (!commonGitDir) {
          return null
        }
        const owningRepoRoots: string[] = []
        const parentRepo = resolveCanonicalPath(dirname(commonGitDir))
        if (parentRepo) {
          owningRepoRoots.push(parentRepo)
        }
        if (basename(commonGitDir) !== '.git') {
          owningRepoRoots.push(commonGitDir)
        }
        return owningRepoRoots.length > 0 ? { worktreeRoot: dir, owningRepoRoots } : null
      }
    } catch {
      // Not a git root; continue walking up.
    }
    const parent = dirname(dir)
    if (parent === dir) {
      return null
    }
    dir = parent
  }
}

function resolveProjectRealRoots(
  project: Project,
  linkedWorktree: VerifiedLinkedWorktree | null,
  caseInsensitive: boolean
): string[] {
  const out: string[] = []
  for (const root of projectRootsOf(project)) {
    const resolved = resolveCanonicalPath(root)
    if (resolved) {
      out.push(resolved)
    }
  }
  if (linkedWorktree) {
    const ownerKeys = new Set(
      linkedWorktree.owningRepoRoots.map((r) => normalizeComparablePath(r, caseInsensitive))
    )
    if (out.some((root) => ownerKeys.has(normalizeComparablePath(root, caseInsensitive)))) {
      out.push(linkedWorktree.worktreeRoot)
    }
  }
  return out
}

function findProjectByCwd(
  projects: readonly Project[],
  resolvedCwd: string,
  caseInsensitive: boolean,
  linkedWorktree: VerifiedLinkedWorktree | null
): Project | null {
  let best: { project: Project; len: number } | null = null
  for (const project of projects) {
    for (const root of resolveProjectRealRoots(project, linkedWorktree, caseInsensitive)) {
      const comparableRoot = normalizeComparablePath(root, caseInsensitive)
      if (
        isPathEqualOrDescendant(resolvedCwd, root, caseInsensitive) &&
        (!best || comparableRoot.length > best.len)
      ) {
        best = { project, len: comparableRoot.length }
      }
    }
  }
  return best?.project ?? null
}

function matchResolvedFolderScope(
  resolvedCwd: string,
  pathScope: string,
  resolvedRoots: readonly string[],
  caseInsensitive: boolean
): boolean {
  const normalizedScope = normalizeSecretPathScope(pathScope)
  if (!normalizedScope) {
    return false
  }
  for (const root of resolvedRoots) {
    const rootNorm = normalizeMatchPath(root)
    const target = rootNorm.endsWith('/')
      ? `${rootNorm}${normalizedScope}`
      : `${rootNorm}/${normalizedScope}`
    if (isPathEqualOrDescendant(resolvedCwd, target, caseInsensitive)) {
      return true
    }
  }
  return false
}

export type CliVaultScopeCheckResult =
  | { allowed: true; resolvedCwd?: string }
  | { allowed: false; reason: string }

/**
 * Validates that the caller's real working directory satisfies a vaulted CLI profile's scope.
 * Global profiles always pass; project and folder scopes resolve symlinks and fail closed.
 */
export function checkCliVaultScope(
  scope: VaultScope | undefined,
  cwd: string | undefined,
  projects: readonly Project[],
  platform: NodeJS.Platform = process.platform
): CliVaultScopeCheckResult {
  if (!scope || scope.kind === 'global') {
    return { allowed: true }
  }
  if (!cwd?.trim()) {
    return {
      allowed: false,
      reason: `Profile is restricted to ${scope.kind} scope and requires a matching workspace cwd.`
    }
  }
  const resolvedCwd = resolveCanonicalPath(cwd)
  if (!resolvedCwd) {
    return {
      allowed: false,
      reason: `Could not verify workspace directory for ${scope.kind}-scoped profile.`
    }
  }
  const caseInsensitive = isCaseInsensitivePlatform(platform)
  const linkedWorktree = resolveVerifiedLinkedWorktree(resolvedCwd, caseInsensitive)

  if (scope.kind === 'project') {
    const matched = findProjectByCwd(projects, resolvedCwd, caseInsensitive, linkedWorktree)
    if (matched && matched.id === scope.projectId) {
      return { allowed: true, resolvedCwd }
    }
    const label = scope.projectName || scope.projectId
    return {
      allowed: false,
      reason: `Profile is restricted to project "${label}" and cannot be used from this workspace.`
    }
  }
  if (scope.projectId) {
    const project = projects.find((p) => p.id === scope.projectId)
    if (
      project &&
      matchResolvedFolderScope(
        resolvedCwd,
        scope.pathScope,
        resolveProjectRealRoots(project, linkedWorktree, caseInsensitive),
        caseInsensitive
      )
    ) {
      return { allowed: true, resolvedCwd }
    }
    const label = scope.projectName || scope.projectId
    return {
      allowed: false,
      reason: `Profile is restricted to folder "${scope.pathScope}" in project "${label}".`
    }
  }
  const allRoots = projects.flatMap((p) =>
    resolveProjectRealRoots(p, linkedWorktree, caseInsensitive)
  )
  if (matchResolvedFolderScope(resolvedCwd, scope.pathScope, allRoots, caseInsensitive)) {
    return { allowed: true, resolvedCwd }
  }
  return {
    allowed: false,
    reason: `Profile is restricted to folder "${scope.pathScope}" and cannot be used from this workspace.`
  }
}

/** Checks that policy and bundle revision did not change between approval and execution admission. */
export function isSameProfilePolicyAndBundle(before: CliVaultEntry, after: CliVaultEntry): boolean {
  return (
    before.id === after.id &&
    before.provider === after.provider &&
    before.accessMode === after.accessMode &&
    before.updatedAt === after.updatedAt &&
    (before.bundleRevision ?? before.updatedAt) === (after.bundleRevision ?? after.updatedAt) &&
    JSON.stringify(before.defaultArgs) === JSON.stringify(after.defaultArgs) &&
    JSON.stringify(before.customConfig ?? null) === JSON.stringify(after.customConfig ?? null) &&
    JSON.stringify(before.scope ?? null) === JSON.stringify(after.scope ?? null) &&
    JSON.stringify(before.botAccess ?? null) === JSON.stringify(after.botAccess ?? null) &&
    JSON.stringify(before.fileNames) === JSON.stringify(after.fileNames)
  )
}
