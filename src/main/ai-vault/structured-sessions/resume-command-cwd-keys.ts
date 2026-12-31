import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import {
  foldDarwinPrivateTmp,
  isRuntimePathAbsolute,
  msysDrivePathToWindows,
  normalizeRuntimePathForLocalPlatform,
  resolveRuntimePath
} from '#shared/file-access/cross-platform-path'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { claudeProjectBuckets } from '../scanners/claude/claude-project-dir-encoding'

const CASE_INSENSITIVE_HOST = process.platform === 'win32' || process.platform === 'darwin'
export const LOCAL_PATH_FLAVOR = process.platform === 'win32' ? 'windows' : 'posix'

export function canonicalizePathInput(rawPath: string): string {
  let value = rawPath
  if (process.platform === 'win32') {
    if (/^(?:\\\\\?\\|\/\/\?\/)UNC[\\/]/i.test(value)) {
      const prefix = value.startsWith('\\\\') ? '\\\\' : '//'
      value = `${prefix}${value.slice(8)}`
    } else if (/^(?:\\\\\?\\|\/\/\?\/)[A-Za-z]:[\\/]/.test(value)) {
      value = value.slice(4)
    }
    value = msysDrivePathToWindows(value)
  }
  return isRuntimePathAbsolute(value, LOCAL_PATH_FLAVOR)
    ? resolveRuntimePath(value, value, LOCAL_PATH_FLAVOR)
    : value
}

export async function isExistingDir(rawPath: string): Promise<boolean> {
  // Admission must probe the same literal folder as the spawn-time fallback resolver.
  const target = canonicalizePathInput(rawPath)
  if (isWslUncPath(target)) {
    return true
  }
  return stat(target).then(
    (info) => info.isDirectory(),
    () => false
  )
}

export async function resolveTerminalCwdCandidates(
  scope: { cwd?: string | null; missingCwdFallback?: string | null } | undefined
): Promise<Set<string> | null> {
  const primaryCwd = scope?.cwd ?? ''
  if (!primaryCwd.trim() || !isRuntimePathAbsolute(primaryCwd, LOCAL_PATH_FLAVOR)) {
    return null
  }
  const candidates = new Set<string>([primaryCwd])
  if (scope && 'missingCwdFallback' in scope && !(await isExistingDir(primaryCwd))) {
    const fallback = scope.missingCwdFallback
    if (!fallback?.trim() || !isRuntimePathAbsolute(fallback, LOCAL_PATH_FLAVOR)) {
      return null
    }
    candidates.add(fallback)
    if (!(await isExistingDir(fallback))) {
      const home = homedir()
      if (home.trim() && isRuntimePathAbsolute(home, LOCAL_PATH_FLAVOR)) {
        candidates.add(home)
      }
    }
  }
  return candidates
}

function addCwdScopeVariant(
  provider: StructuredAgentId,
  candidate: string,
  keys: Set<string>
): void {
  if (!candidate.trim()) {
    return
  }
  const normalized = foldDarwinPrivateTmp(
    normalizeRuntimePathForLocalPlatform(candidate, process.platform),
    process.platform
  )
  keys.add(`path:${CASE_INSENSITIVE_HOST ? normalized.toLowerCase() : normalized}`)
  if (provider === 'claude') {
    // Claude buckets fold non-alphanumerics to `-`, so distinct paths like my_app/my-app collide.
    for (const variant of candidate === normalized ? [candidate] : [candidate, normalized]) {
      for (const bucket of claudeProjectBuckets(variant)) {
        keys.add(`bucket:${CASE_INSENSITIVE_HOST ? bucket.toLowerCase() : bucket}`)
      }
    }
  }
}

// POSIX whitespace is literal; realpath and provider bucket keys establish aliases.
function cwdPathVariants(rawPath: string): readonly string[] {
  if (process.platform !== 'win32') {
    return [rawPath]
  }
  // Keep the existing conservative Windows path spelling compatibility.
  const trimmed = rawPath.trim()
  return rawPath === trimmed ? [rawPath] : [rawPath, trimmed]
}

/** Pure synchronous lexical/bucket keys (a strict subset of `cwdScopeKeys`) for early conflict refusal without realpath I/O. */
export function lexicalCwdScopeKeys(provider: StructuredAgentId, rawPath: string): Set<string> {
  const keys = new Set<string>()
  for (const variant of cwdPathVariants(rawPath)) {
    addCwdScopeVariant(provider, canonicalizePathInput(variant), keys)
  }
  return keys
}

export async function cwdScopeKeys(
  provider: StructuredAgentId,
  rawPath: string
): Promise<Set<string>> {
  const keys = lexicalCwdScopeKeys(provider, rawPath)
  for (const variant of cwdPathVariants(rawPath)) {
    const canonical = canonicalizePathInput(variant)
    if (!isWslUncPath(canonical)) {
      const resolved =
        (await realpath(variant).catch(() => null)) ??
        (canonical !== variant ? await realpath(canonical).catch(() => null) : null)
      if (resolved) {
        for (const resolvedVariant of cwdPathVariants(resolved)) {
          addCwdScopeVariant(provider, canonicalizePathInput(resolvedVariant), keys)
        }
      }
    }
  }
  return keys
}
