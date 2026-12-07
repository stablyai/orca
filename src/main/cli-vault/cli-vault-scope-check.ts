import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { VaultScope } from '../../shared/agent-secrets/vault-scope'
import type { CliVaultEntry } from '../../shared/cli-vault/cli-vault-types'
import type { Project } from '../../shared/project/project-types'
import {
  matchSecretPathScopeSpecificity,
  normalizeMatchPath
} from '../../shared/project/secrets/secret-scope-matching'
import { getBrowserPasswordVaultProfileDirectory } from '../browser-passwords/browser-password-vault-directory'
import { projectRootsOf } from './project-secrets-project-match'

export function loadLocalProjectsFallback(): Project[] {
  try {
    const dir = getBrowserPasswordVaultProfileDirectory() ?? app.getPath('userData')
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

function findProjectByCwd(projects: readonly Project[], cwd: string): Project | null {
  const normalizedCwd = normalizeMatchPath(cwd).toLowerCase()
  let best: { project: Project; len: number } | null = null
  for (const project of projects) {
    for (const root of projectRootsOf(project)) {
      const lowerRoot = root.toLowerCase()
      const prefix = lowerRoot.endsWith('/') ? lowerRoot : `${lowerRoot}/`
      if (
        (normalizedCwd === lowerRoot || normalizedCwd.startsWith(prefix)) &&
        (!best || lowerRoot.length > best.len)
      ) {
        best = { project, len: lowerRoot.length }
      }
    }
  }
  return best?.project ?? null
}

/**
 * Validates that the caller's working directory satisfies a vaulted CLI profile's scope.
 * Global profiles always pass; project and folder scopes fail closed without a matching workspace.
 */
export function checkCliVaultScope(
  scope: VaultScope | undefined,
  cwd: string | undefined,
  projects: readonly Project[]
): { allowed: true } | { allowed: false; reason: string } {
  if (!scope || scope.kind === 'global') {
    return { allowed: true }
  }
  if (!cwd?.trim()) {
    return {
      allowed: false,
      reason: `Profile is restricted to ${scope.kind} scope and requires a matching workspace cwd.`
    }
  }
  if (scope.kind === 'project') {
    const matched = findProjectByCwd(projects, cwd)
    if (matched && matched.id === scope.projectId) {
      return { allowed: true }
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
      matchSecretPathScopeSpecificity(cwd, scope.pathScope, projectRootsOf(project)) >= 0
    ) {
      return { allowed: true }
    }
    const label = scope.projectName || scope.projectId
    return {
      allowed: false,
      reason: `Profile is restricted to folder "${scope.pathScope}" in project "${label}".`
    }
  }
  const allRoots = projects.flatMap(projectRootsOf)
  if (matchSecretPathScopeSpecificity(cwd, scope.pathScope, allRoots) >= 0) {
    return { allowed: true }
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
