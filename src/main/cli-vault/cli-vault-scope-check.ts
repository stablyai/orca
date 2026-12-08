import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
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
import {
  findVerifiedLinkedWorktreeForRoots,
  isPathEqualOrDescendant
} from './verified-git-worktree'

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

async function resolveCanonicalPath(targetPath: string): Promise<string | null> {
  try {
    return await realpath(targetPath)
  } catch {
    return null
  }
}

function normalizeComparablePath(p: string, caseInsensitive: boolean): string {
  const norm = normalizeMatchPath(p)
  return caseInsensitive ? norm.toLowerCase() : norm
}

async function resolveProjectRealRoots(
  project: Project,
  resolvedCwd: string,
  caseInsensitive: boolean
): Promise<string[]> {
  const out: string[] = []
  for (const root of projectRootsOf(project)) {
    const resolved = await resolveCanonicalPath(root)
    if (resolved) {
      out.push(resolved)
    }
  }
  if (!out.some((root) => isPathEqualOrDescendant(resolvedCwd, root, caseInsensitive))) {
    const linked = await findVerifiedLinkedWorktreeForRoots(resolvedCwd, out, caseInsensitive)
    if (linked) {
      out.push(linked.worktreeRoot)
    }
  }
  return out
}

async function findProjectByCwd(
  projects: readonly Project[],
  resolvedCwd: string,
  caseInsensitive: boolean
): Promise<Project | null> {
  let best: { project: Project; len: number } | null = null
  for (const project of projects) {
    for (const root of await resolveProjectRealRoots(project, resolvedCwd, caseInsensitive)) {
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
export async function checkCliVaultScope(
  scope: VaultScope | undefined,
  cwd: string | undefined,
  projects: readonly Project[],
  platform: NodeJS.Platform = process.platform
): Promise<CliVaultScopeCheckResult> {
  if (!scope || scope.kind === 'global') {
    return { allowed: true }
  }
  if (!cwd?.trim()) {
    return {
      allowed: false,
      reason: `Profile is restricted to ${scope.kind} scope and requires a matching workspace cwd.`
    }
  }
  const resolvedCwd = await resolveCanonicalPath(cwd)
  if (!resolvedCwd) {
    return {
      allowed: false,
      reason: `Could not verify workspace directory for ${scope.kind}-scoped profile.`
    }
  }
  const caseInsensitive = isCaseInsensitivePlatform(platform)

  if (scope.kind === 'project') {
    const matched = await findProjectByCwd(projects, resolvedCwd, caseInsensitive)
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
        await resolveProjectRealRoots(project, resolvedCwd, caseInsensitive),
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
  const allRoots = (
    await Promise.all(projects.map((p) => resolveProjectRealRoots(p, resolvedCwd, caseInsensitive)))
  ).flat()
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
