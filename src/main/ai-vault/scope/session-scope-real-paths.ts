import { realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../shared/file-access/cross-platform-path'
import { sessionFileExecutionNamespace } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { isWslBackedPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known'

type AiVaultScopeLink = { scopePath: string; realPath: string }

export type AiVaultScopeRealPaths = {
  /** Admit both registered spellings and resolved paths. */
  scanScopePaths: readonly string[]
  links: readonly AiVaultScopeLink[]
}

/** Resolve on the execution host so links refer to the filesystem that recorded each cwd. */
export async function resolveAiVaultScopeRealPaths(
  scopePaths: readonly string[]
): Promise<AiVaultScopeRealPaths> {
  const links: AiVaultScopeLink[] = []
  for (const scopePath of scopePaths) {
    // Windows cannot resolve Linux symlinks through a WSL share, and the read boots a stopped distro.
    if (!isAbsolute(scopePath) || isWslBackedPath(scopePath)) {
      continue
    }
    const realPath = await realpath(scopePath).catch(() => null)
    if (realPath && !sameComparisonPath(realPath, scopePath)) {
      links.push({ scopePath, realPath })
    }
  }
  const scanScopePaths = [...scopePaths]
  for (const { realPath } of links) {
    if (!scanScopePaths.some((path) => sameComparisonPath(path, realPath))) {
      scanScopePaths.push(realPath)
    }
  }
  return { scanScopePaths, links }
}

/** Add matching-only aliases without resolving arbitrary cwds on network mounts or protected folders. */
export function attachAiVaultScopeCwdAliases(
  result: AiVaultListResult,
  scope: AiVaultScopeRealPaths
): AiVaultListResult {
  if (scope.links.length === 0) {
    return result
  }
  const aliasesByCwd = new Map<string, string[]>()
  let changed = false
  const sessions: AiVaultSession[] = []
  for (const session of result.sessions) {
    const cwd = session.cwd
    // Windows cannot resolve the Linux cwds carried by WSL rows.
    if (!cwd || !isAbsolute(cwd) || sessionFileExecutionNamespace(session.filePath) !== 'native') {
      sessions.push(session)
      continue
    }
    let aliases = aliasesByCwd.get(cwd)
    if (!aliases) {
      aliases = scopeAliasesFor(cwd, scope.links)
      aliasesByCwd.set(cwd, aliases)
    }
    if (aliases.length === 0) {
      sessions.push(session)
      continue
    }
    changed = true
    sessions.push({ ...session, cwdAliases: aliases })
  }
  return changed ? { ...result, sessions } : result
}

// A selected row can record a linked root or its real spelling. Only resolve registered roots.
export function sessionWithWorkspaceAliases(
  session: AiVaultSession,
  scope: AiVaultScopeRealPaths
): AiVaultSession {
  const { cwd, filePath } = session
  if (
    !scope.links.length ||
    !cwd ||
    !isAbsolute(cwd) ||
    sessionFileExecutionNamespace(filePath) !== 'native'
  ) {
    return session
  }
  const physical = resolveRegisteredCwd(cwd, scope.links)
  const aliases = scopeAliasesFor(physical, scope.links)
  if (physical !== cwd) {
    aliases.push(physical)
  }
  return aliases.length ? { ...session, cwdAliases: aliases } : session
}

function resolveRegisteredCwd(cwd: string, links: readonly AiVaultScopeLink[]): string {
  let path = cwd
  let remaining = Infinity
  for (;;) {
    let closest: { realPath: string; suffix: string } | undefined
    for (const { scopePath, realPath } of links) {
      const suffix = relativePathInsideRoot(scopePath, path)
      if (suffix !== null && (!closest || suffix.length < closest.suffix.length)) {
        closest = { realPath, suffix }
      }
    }
    if (!closest) {
      return path
    }
    // realpath resolved the entire prefix, so a nested link must consume more of the suffix.
    const { realPath, suffix } = closest
    if (suffix.length >= remaining) {
      throw new Error('Inconsistent workspace links')
    }
    remaining = suffix.length
    path = suffix ? join(realPath, suffix) : realPath
  }
}

function scopeAliasesFor(cwd: string, links: readonly AiVaultScopeLink[]): string[] {
  const aliases: string[] = []
  for (const { scopePath, realPath } of links) {
    const suffix = relativePathInsideRoot(realPath, cwd)
    if (suffix !== null) {
      aliases.push(suffix ? join(scopePath, suffix) : scopePath)
    }
  }
  return aliases
}

function sameComparisonPath(left: string, right: string): boolean {
  return normalizeRuntimePathForComparison(left) === normalizeRuntimePathForComparison(right)
}
