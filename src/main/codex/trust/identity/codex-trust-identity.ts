import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join, posix as pathPosix, win32 as pathWin32 } from 'node:path'
import { foldWslUncPathCaseInsensitiveParts } from '../../../../shared/file-access/wsl-paths'
import type { CodexEventLabel, CodexTrustEntry } from '../toml/config-toml-trust'
import { observeResolvedFilePath } from '../../../filesystem/file-content-observation'

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize)
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalize((value as Record<string, unknown>)[key])
    }
    return sorted
  }
  return value
}

function matcherPatternForEvent(
  eventLabel: CodexEventLabel,
  matcher: string | undefined
): string | undefined {
  switch (eventLabel) {
    case 'user_prompt_submit':
    case 'stop':
    case 'interrupt':
      return undefined
    case 'pre_tool_use':
    case 'permission_request':
    case 'post_tool_use':
    case 'pre_compact':
    case 'post_compact':
    case 'session_start':
    case 'session_end':
    case 'subagent_start':
    case 'subagent_stop':
      return matcher
  }
}

// Match discovery.rs normalize_command_hook because Codex hashes the normalized timeout.
export function normalizeCodexHookTimeoutSec(
  eventLabel: CodexEventLabel,
  timeoutSec: number | undefined
): number {
  if (eventLabel === 'interrupt' || eventLabel === 'session_end') {
    return Math.min(3, Math.max(1, timeoutSec ?? 1))
  }
  return Math.max(1, timeoutSec ?? 600)
}

export function computeCodexTrustedHash(entry: CodexTrustEntry): string {
  const handler: Record<string, unknown> = {
    type: 'command',
    command: entry.command,
    timeout: normalizeCodexHookTimeoutSec(entry.eventLabel, entry.timeoutSec),
    async: entry.async ?? false
  }
  if (entry.statusMessage !== undefined) {
    handler.statusMessage = entry.statusMessage
  }
  const identity: Record<string, unknown> = {
    event_name: entry.eventLabel,
    hooks: [handler]
  }
  const matcher = matcherPatternForEvent(entry.eventLabel, entry.matcher)
  if (matcher !== undefined) {
    identity.matcher = matcher
  }
  const serialized = JSON.stringify(canonicalize(identity))
  return `sha256:${createHash('sha256').update(serialized).digest('hex')}`
}

export function computeCodexTrustKey(entry: CodexTrustEntry): string {
  return `${normalizeCodexTrustSourcePath(entry.sourcePath)}:${entry.eventLabel}:${entry.groupIndex}:${entry.handlerIndex}`
}

export function getExplicitHomeCodexHookSourcePath(sourcePath: string): string {
  // Match discovery: resolve the home while keeping the hooks.json leaf logical.
  return observeResolvedFilePath(
    'trust-source',
    sourcePath,
    getResolvedHomeCodexHookSourcePath(sourcePath, () =>
      resolveThroughExistingAncestor(dirname(sourcePath))
    )
  )
}

export async function getExplicitHomeCodexHookSourcePathAsync(sourcePath: string): Promise<string> {
  if (process.platform !== 'win32' && isUnambiguousWindowsPath(sourcePath)) {
    return observeResolvedFilePath(
      'trust-source',
      sourcePath,
      normalizeCodexTrustSourcePath(sourcePath)
    )
  }
  const realHomePath = await resolveThroughExistingAncestorAsync(dirname(sourcePath))
  return observeResolvedFilePath(
    'trust-source',
    sourcePath,
    normalizeCodexTrustSourcePath(join(realHomePath, basename(sourcePath)))
  )
}

/** A home directory as spelled and with symlinks resolved, read once before a pure merge. */
export type ResolvedCodexHome = { path: string; realPath: string }

/** The hook-trust source path Codex records for a file directly inside a home. */
export function getResolvedHomeCodexHookSourcePath(
  sourcePath: string,
  getRealHomePath: () => string
): string {
  if (process.platform !== 'win32' && isUnambiguousWindowsPath(sourcePath)) {
    return normalizeCodexTrustSourcePath(sourcePath)
  }
  return normalizeCodexTrustSourcePath(join(getRealHomePath(), basename(sourcePath)))
}

// Resolve ancestor symlinks even when the home does not exist yet.
function resolveThroughExistingAncestor(path: string): string {
  const missing: string[] = []
  let current = path
  for (;;) {
    try {
      return join(realpathSync.native(current), ...missing.toReversed())
    } catch {
      const parent = dirname(current)
      if (parent === current) {
        return path
      }
      missing.push(basename(current))
      current = parent
    }
  }
}

async function resolveThroughExistingAncestorAsync(path: string): Promise<string> {
  const missing: string[] = []
  let current = path
  for (;;) {
    try {
      return join(await realpath(current), ...missing.toReversed())
    } catch {
      const parent = dirname(current)
      if (parent === current) {
        return path
      }
      missing.push(basename(current))
      current = parent
    }
  }
}

export function normalizeCodexTrustSourcePath(sourcePath: string): string {
  if (isWindowsPathForTrustSource(sourcePath)) {
    const withoutDevicePrefix = stripWindowsDevicePrefix(sourcePath)
    const normalized = pathWin32.isAbsolute(withoutDevicePrefix)
      ? pathWin32.normalize(withoutDevicePrefix)
      : pathWin32.resolve(withoutDevicePrefix)
    return trimNonRootTrailingSeparators(normalized, pathWin32.parse(normalized).root, /[\\/]/)
  }
  const normalized = pathPosix.isAbsolute(sourcePath)
    ? pathPosix.normalize(sourcePath)
    : pathPosix.resolve(sourcePath)
  return trimNonRootTrailingSeparators(normalized, pathPosix.parse(normalized).root, /\//)
}

function trimNonRootTrailingSeparators(path: string, root: string, separators: RegExp): string {
  let end = path.length
  while (end > root.length && separators.test(path[end - 1]!)) {
    end -= 1
  }
  return path.slice(0, end)
}

function stripWindowsDevicePrefix(sourcePath: string): string {
  const unc = /^(?:\\\\\?|\\\\\.)\\UNC\\/i.exec(sourcePath)
  if (unc) {
    return `\\\\${sourcePath.slice(unc[0].length)}`
  }
  const drive = /^(?:\\\\\?|\\\\\.)\\(?=[A-Za-z]:[\\/])/i.exec(sourcePath)
  return drive ? sourcePath.slice(drive[0].length) : sourcePath
}

export function usesWindowsCodexPathSeparators(sourcePath: string): boolean {
  return isUnambiguousWindowsPath(sourcePath) || sourcePath.startsWith('//')
}

function isUnambiguousWindowsPath(sourcePath: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(sourcePath) || sourcePath.startsWith('\\\\')
}

function isWindowsPathForTrustSource(sourcePath: string): boolean {
  return (
    isUnambiguousWindowsPath(sourcePath) ||
    (process.platform === 'win32' &&
      (sourcePath.startsWith('//') || !pathPosix.isAbsolute(sourcePath)))
  )
}

export function normalizeCodexTrustProjectPath(projectPath: string): string {
  if (!usesWindowsCodexPathSeparators(projectPath)) {
    return projectPath
  }
  const slashedPath = projectPath.replace(/\\/g, '/')
  return foldWslUncPathCaseInsensitiveParts(slashedPath) ?? slashedPath.toLowerCase()
}

export function codexTrustSourcePathsEqual(left: string, right: string): boolean {
  const normalizeForLookup = (sourcePath: string): string =>
    normalizeCodexTrustProjectPath(
      sourcePath.startsWith('//') ? sourcePath : normalizeCodexTrustSourcePath(sourcePath)
    )
  return normalizeForLookup(left) === normalizeForLookup(right)
}

export function normalizeCodexTrustProjectRevocationPath(projectPath: string): string {
  const normalized = normalizeCodexTrustProjectPath(projectPath)
  return usesWindowsCodexPathSeparators(projectPath) ? normalized.toLowerCase() : normalized
}

export type ParsedCodexTrustKey = {
  sourcePath: string
  eventLabel: CodexEventLabel
  groupIndex: number
  handlerIndex: number
}

export function parseCodexTrustKey(key: string): ParsedCodexTrustKey | null {
  const lastColon = key.lastIndexOf(':')
  if (lastColon === -1) {
    return null
  }
  const handlerStr = key.slice(lastColon + 1)
  if (!isCanonicalNonNegativeInt(handlerStr)) {
    return null
  }
  const secondLast = key.lastIndexOf(':', lastColon - 1)
  if (secondLast === -1) {
    return null
  }
  const groupStr = key.slice(secondLast + 1, lastColon)
  if (!isCanonicalNonNegativeInt(groupStr)) {
    return null
  }
  const thirdLast = key.lastIndexOf(':', secondLast - 1)
  if (thirdLast === -1) {
    return null
  }
  const eventLabel = key.slice(thirdLast + 1, secondLast)
  if (!isCodexEventLabel(eventLabel)) {
    return null
  }
  const sourcePath = key.slice(0, thirdLast)
  if (sourcePath.length === 0) {
    return null
  }
  return {
    sourcePath,
    eventLabel,
    groupIndex: Number(groupStr),
    handlerIndex: Number(handlerStr)
  }
}

function isCanonicalNonNegativeInt(value: string): boolean {
  return /^(0|[1-9]\d*)$/.test(value)
}

function isCodexEventLabel(value: string): value is CodexEventLabel {
  return (
    value === 'pre_tool_use' ||
    value === 'permission_request' ||
    value === 'post_tool_use' ||
    value === 'pre_compact' ||
    value === 'post_compact' ||
    value === 'session_start' ||
    value === 'session_end' ||
    value === 'user_prompt_submit' ||
    value === 'subagent_start' ||
    value === 'subagent_stop' ||
    value === 'stop' ||
    value === 'interrupt'
  )
}

export function normalizeCodexHookTrustLookupKey(key: string): string {
  const parsed = parseCodexTrustKey(key)
  const foldedPath = normalizeCodexTrustProjectPath(
    parsed
      ? parsed.sourcePath.startsWith('//')
        ? parsed.sourcePath
        : normalizeCodexTrustSourcePath(parsed.sourcePath)
      : key
  )
  return parsed
    ? `${foldedPath}:${parsed.eventLabel}:${parsed.groupIndex}:${parsed.handlerIndex}`
    : foldedPath
}
