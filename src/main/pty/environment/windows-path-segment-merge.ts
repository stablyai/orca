import { homedir } from 'node:os'
import {
  expandWindowsEnvironmentVariables,
  expandWindowsPathEnvironmentVariables
} from '../../../shared/shell/launch/windows-environment-expansion'
import { getWindowsAppendOnlySeedDirectories } from '../../../shared/shell/command-resolution/windows-append-only-seed-dirs'
import {
  boundWindowsPathEnv,
  fitWindowsPathSegments,
  normalizeWindowsPathSegmentKey
} from '../../../shared/shell/launch/windows-path-budget'

export function resolvePathEnvKey(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
  platform: NodeJS.Platform,
  hostEnv: NodeJS.ProcessEnv = process.env
): string {
  if (platform !== 'win32') {
    return 'PATH'
  }
  // Match the daemon env-block spelling so merging cannot resurrect a shadow PATH key.
  return firstWindowsPathEnvKey(env) ?? firstWindowsPathEnvKey(hostEnv) ?? 'Path'
}

// Object order preserves the first case-insensitive Win32 env-block match.
function firstWindowsPathEnvKey(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>
): string | undefined {
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path' && env[key] !== undefined) {
      return key
    }
  }
  return undefined
}

function normalizeSegmentKey(segment: string): string {
  return normalizeWindowsPathSegmentKey(segment)
}

function dedupeSegments(segments: string[]): string[] {
  const seen = new Set<string>()
  return segments.filter((segment) => {
    const key = normalizeSegmentKey(segment)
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

export function mergeWindowsPathSegments(
  env: NodeJS.ProcessEnv,
  persistedSegments: string[],
  platform: NodeJS.Platform,
  sourceEnv: NodeJS.ProcessEnv,
  excludedKeys?: ReadonlySet<string>
): void {
  expandWindowsPathEnvironmentVariables(env, platform)
  const pathKey = resolvePathEnvKey(env, platform, sourceEnv)
  const pathDelimiter = platform === 'win32' ? ';' : ':'
  const currentPath =
    env[pathKey] ?? expandWindowsEnvironmentVariables(sourceEnv[pathKey] ?? '', sourceEnv)
  const currentSegments = splitPathSegments(currentPath, pathDelimiter)
  const excluded = excludedKeys && excludedKeys.size > 0 ? excludedKeys : undefined

  if (persistedSegments.length === 0) {
    if (excluded) {
      const kept = currentSegments.filter((segment) => !excluded.has(normalizeSegmentKey(segment)))
      const next = (
        platform === 'win32' ? fitWindowsPathSegments(kept, { env: sourceEnv }) : kept
      ).join(pathDelimiter)
      if (next !== currentPath) {
        env[pathKey] = next
      }
      return
    }
    boundWindowsPathEnv(env, { platform })
    return
  }

  const persisted = dedupeSegments(
    excluded
      ? persistedSegments.filter((segment) => !excluded.has(normalizeSegmentKey(segment)))
      : persistedSegments
  )
  const persistedKeys = new Set(persisted.map(normalizeSegmentKey))
  // Why: keep launch-time and Orca-injected entries that have no persisted position.
  const injected = dedupeSegments(
    currentSegments.filter((segment) => {
      const key = normalizeSegmentKey(segment)
      return !persistedKeys.has(key) && !excluded?.has(key)
    })
  )
  // Why: append-only seeds must not outrank the user PATH on re-merge either (#64287).
  const appendOnlyKeys = new Set(
    getWindowsAppendOnlySeedDirectories(homedir()).map(normalizeSegmentKey)
  )
  const isAppendOnly = (segment: string): boolean =>
    appendOnlyKeys.has(normalizeSegmentKey(segment))
  const appendedSeeds = injected.filter(isAppendOnly)
  const lowPriorityKeys = new Set(appendedSeeds.map(normalizeSegmentKey))
  const mergedSegments = [
    ...injected.filter((segment) => !isAppendOnly(segment)),
    ...persisted,
    ...appendedSeeds
  ]
  const merged = (
    platform === 'win32'
      ? fitWindowsPathSegments(mergedSegments, { env: sourceEnv, lowPriorityKeys })
      : mergedSegments
  ).join(pathDelimiter)

  if (merged !== currentPath) {
    env[pathKey] = merged
  }
}
