import { homedir } from 'node:os'
import {
  expandWindowsEnvironmentVariables,
  expandWindowsPathEnvironmentVariables
} from '#shared/shell/launch/windows-environment-expansion'
import { getWindowsAppendOnlySeedDirectories } from '#shared/shell/command-resolution/windows-append-only-seed-dirs'
import { normalizeWindowsPathSegmentKey } from '#shared/shell/launch/windows-path-budget'
import { resolvePathEnvKey, applyWindowsAppPath, windowsAppPathOwner } from './windows-app-path'
export { resolvePathEnvKey } from './windows-app-path'

function normalizeSegmentKey(segment: string): string {
  const trimmed = segment.replace(/[\\/]+$/, '')
  // Preserve a root separator: C: is drive-relative, unlike C:\.
  return (/^[a-z]:$/i.test(trimmed) && trimmed !== segment ? `${trimmed}\\` : trimmed).toLowerCase()
}

function dedupeSegments(
  segments: readonly string[],
  segmentKey: (segment: string) => string
): string[] {
  const seen = new Set<string>()
  return segments.filter((segment) => {
    const key = segmentKey(segment)
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

function splitPathSegments(pathValue: string, pathDelimiter: string): string[] {
  return pathValue
    .split(pathDelimiter)
    .map((segment) => segment.trim())
    .filter(Boolean)
}

let portableBins: readonly string[] = []

export function setPortableAgentBins(dirs: readonly string[]): void {
  portableBins = dirs
}

// A shell refresh may restore the desktop CLI ahead of a portable copy. Preserve explicit PATHs that omit it.
export function orderPortableAgentBins(segments: string[]): string[] {
  if (!portableBins.length) {
    return segments
  }
  const present = new Set(segments.map(normalizeWindowsPathSegmentKey))
  const preferred = portableBins.filter((dir) => present.has(normalizeWindowsPathSegmentKey(dir)))
  if (!preferred.length) {
    return segments
  }
  return dedupeSegments([...preferred, ...segments], normalizeWindowsPathSegmentKey)
}

export function mergeWindowsPathSegments(
  env: NodeJS.ProcessEnv,
  persistedSegments: string[],
  platform: NodeJS.Platform,
  sourceEnv: NodeJS.ProcessEnv
): void {
  const owner = platform === 'win32' ? (windowsAppPathOwner(env) ?? null) : null
  expandWindowsPathEnvironmentVariables(env, platform)
  const pathKey = resolvePathEnvKey(env, platform, sourceEnv)
  const pathDelimiter = platform === 'win32' ? ';' : ':'
  const segmentKey = platform === 'win32' ? normalizeWindowsPathSegmentKey : normalizeSegmentKey
  const currentPath =
    env[pathKey] ?? expandWindowsEnvironmentVariables(sourceEnv[pathKey] ?? '', sourceEnv)
  const currentSegments = splitPathSegments(currentPath, pathDelimiter)
  if (persistedSegments.length === 0 && platform !== 'win32') {
    return
  }
  const appendOnlyKeys = new Set(getWindowsAppendOnlySeedDirectories(homedir()).map(segmentKey))
  const isAppendOnly = (segment: string): boolean => appendOnlyKeys.has(segmentKey(segment))
  const persisted = dedupeSegments(persistedSegments, segmentKey)
  const persistedKeys = new Set(persisted.map(segmentKey))
  const injected = dedupeSegments(
    currentSegments.filter((segment) => !persistedKeys.has(segmentKey(segment))),
    segmentKey
  )
  const appended = injected.filter(isAppendOnly)
  const merged =
    persistedSegments.length === 0
      ? env[pathKey]
      : [...injected.filter((segment) => !isAppendOnly(segment)), ...persisted, ...appended].join(
          pathDelimiter
        )
  const ordered =
    platform === 'win32' && portableBins.length && merged
      ? orderPortableAgentBins(merged.split(';')).join(';')
      : merged
  applyWindowsAppPath(env, ordered === currentPath ? env[pathKey] : ordered, {
    platform,
    owner,
    sourceEnv,
    authoritativeSegments: persistedSegments,
    lowPrioritySegments: persistedSegments.length === 0 ? [] : appended
  })
}
