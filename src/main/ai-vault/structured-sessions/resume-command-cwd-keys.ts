import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import {
  foldDarwinPrivateTmp,
  isRuntimePathAbsolute,
  msysDrivePathToWindows,
  normalizeRuntimePathForLocalPlatform,
  resolveRuntimePath
} from '../../../shared/file-access/cross-platform-path'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { StructuredAgentId } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { claudeProjectBuckets } from '../scanners/claude/claude-project-dir-encoding'

const CASE_INSENSITIVE_HOST = process.platform === 'win32' || process.platform === 'darwin'
export const LOCAL_PATH_FLAVOR = process.platform === 'win32' ? 'windows' : 'posix'

export function canonicalizePathInput(rawPath: string): string {
  let value = rawPath.trim()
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
  const primaryCwd = scope?.cwd?.trim() ?? ''
  if (!primaryCwd || !isRuntimePathAbsolute(primaryCwd, LOCAL_PATH_FLAVOR)) {
    return null
  }
  const candidates = new Set<string>([primaryCwd])
  if (scope && 'missingCwdFallback' in scope && !(await isExistingDir(primaryCwd))) {
    const fallback = scope.missingCwdFallback?.trim()
    if (!fallback || !isRuntimePathAbsolute(fallback, LOCAL_PATH_FLAVOR)) {
      return null
    }
    candidates.add(fallback)
    if (!(await isExistingDir(fallback))) {
      const home = homedir().trim()
      if (home && isRuntimePathAbsolute(home, LOCAL_PATH_FLAVOR)) {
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
  const trimmed = candidate.trim()
  if (!trimmed) {
    return
  }
  const normalized = foldDarwinPrivateTmp(
    normalizeRuntimePathForLocalPlatform(trimmed, process.platform),
    process.platform
  )
  keys.add(`path:${CASE_INSENSITIVE_HOST ? normalized.toLowerCase() : normalized}`)
  if (provider === 'claude') {
    // Claude buckets fold non-alphanumerics to `-`, so distinct paths like my_app/my-app collide.
    for (const variant of trimmed === normalized ? [trimmed] : [trimmed, normalized]) {
      for (const bucket of claudeProjectBuckets(variant)) {
        keys.add(`bucket:${CASE_INSENSITIVE_HOST ? bucket.toLowerCase() : bucket}`)
      }
    }
  }
}

/** Pure synchronous lexical/bucket keys (a strict subset of `cwdScopeKeys`) for early conflict refusal without realpath I/O. */
export function lexicalCwdScopeKeys(provider: StructuredAgentId, rawPath: string): Set<string> {
  const keys = new Set<string>()
  addCwdScopeVariant(provider, canonicalizePathInput(rawPath), keys)
  return keys
}

export async function cwdScopeKeys(
  provider: StructuredAgentId,
  rawPath: string
): Promise<Set<string>> {
  const trimmedRaw = rawPath.trim()
  const canonical = canonicalizePathInput(trimmedRaw)
  const keys = new Set<string>()
  addCwdScopeVariant(provider, canonical, keys)
  if (!isWslUncPath(canonical)) {
    const resolved =
      (await realpath(trimmedRaw).catch(() => null)) ??
      (canonical !== trimmedRaw ? await realpath(canonical).catch(() => null) : null)
    if (resolved) {
      addCwdScopeVariant(provider, canonicalizePathInput(resolved), keys)
    }
  }
  return keys
}
