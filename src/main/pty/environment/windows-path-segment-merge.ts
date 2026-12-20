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
import {
  captureLegacyTerminalShimDirs,
  isRetiredTerminalShimPathEntry
} from '../shell-startup/legacy-terminal-shim-dir'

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
  excludedKeys?: ReadonlySet<string>,
  excludedShimDirs?: readonly string[]
): void {
  expandWindowsPathEnvironmentVariables(env, platform)
  const pathKey = resolvePathEnvKey(env, platform, sourceEnv)
  const pathDelimiter = platform === 'win32' ? ';' : ':'
  const currentPath =
    env[pathKey] ?? expandWindowsEnvironmentVariables(sourceEnv[pathKey] ?? '', sourceEnv)
  const currentSegments = splitPathSegments(currentPath, pathDelimiter)
  const excluded = excludedKeys && excludedKeys.size > 0 ? excludedKeys : undefined
  const expansionEnv: NodeJS.ProcessEnv = platform === 'win32' ? { ...sourceEnv, ...env } : env
  const expandIfWindows = (value: string): string =>
    platform === 'win32' && value.includes('%')
      ? expandWindowsEnvironmentVariables(value, expansionEnv)
      : value
  const shimDirs =
    platform === 'win32'
      ? [
          ...new Set(
            [
              ...captureLegacyTerminalShimDirs(env, platform),
              ...captureLegacyTerminalShimDirs(sourceEnv, platform),
              ...(excludedShimDirs ?? [])
            ].flatMap((dir) => {
              const expanded = expandIfWindows(dir)
              return expanded !== dir ? [dir, expanded] : [dir]
            })
          )
        ]
      : (excludedShimDirs ?? [])
  const isExcluded = (segment: string): boolean => {
    if (excluded?.has(normalizeSegmentKey(segment))) {
      return true
    }
    if (platform !== 'win32') {
      return false
    }
    // Filter expanded retired shims before fit so they cannot displace real tool dirs.
    const expanded = expandIfWindows(segment)
    return (
      isRetiredTerminalShimPathEntry(segment, shimDirs, platform) ||
      (expanded !== segment && isRetiredTerminalShimPathEntry(expanded, shimDirs, platform))
    )
  }

  if (persistedSegments.length === 0) {
    const kept = currentSegments.filter((segment) => !isExcluded(segment))
    if (excluded || kept.length !== currentSegments.length) {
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

  const persisted = dedupeSegments(persistedSegments.filter((segment) => !isExcluded(segment)))
  const persistedKeys = new Set(persisted.map(normalizeSegmentKey))
  // Why: keep launch-time and Orca-injected entries that have no persisted position.
  const injected = dedupeSegments(
    currentSegments.filter((segment) => {
      const key = normalizeSegmentKey(segment)
      return !persistedKeys.has(key) && !isExcluded(segment)
    })
  )
  // Why: append-only seeds must not outrank the user PATH on re-merge either (#64287).
  const appendOnlyKeys = new Set(
    getWindowsAppendOnlySeedDirectories(homedir()).map(normalizeSegmentKey)
  )
  const isAppendOnly = (segment: string): boolean =>
    appendOnlyKeys.has(normalizeSegmentKey(segment))
  const appendedSeeds = injected.filter(isAppendOnly)
  const mergedSegments = [
    ...injected.filter((segment) => !isAppendOnly(segment)),
    ...persisted,
    ...appendedSeeds
  ]
  const lowPriorityKeys = new Set(appendedSeeds.map(normalizeSegmentKey))
  const merged = (
    platform === 'win32'
      ? fitWindowsPathSegments(mergedSegments, { env: sourceEnv, lowPriorityKeys })
      : mergedSegments
  ).join(pathDelimiter)

  if (merged !== currentPath) {
    env[pathKey] = merged
  }
}
