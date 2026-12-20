import { homedir } from 'node:os'
import {
  expandWindowsEnvironmentVariables,
  expandWindowsPathEnvironmentVariables
} from '../../../shared/shell/launch/windows-environment-expansion'
import { getWindowsAppendOnlySeedDirectories } from '../../../shared/shell/command-resolution/windows-append-only-seed-dirs'
import {
  boundWindowsPathEnv,
  normalizeWindowsPathSegmentKey,
  WINDOWS_SAFE_PATH_MAX_CHARS
} from '../../../shared/shell/launch/windows-path-budget'
import { stripLegacyTerminalShimEnv } from '../shell-startup/legacy-terminal-shim-dir'

type SeedRecovery = {
  pathKey: string
  path: string | undefined
  dropped: string[]
  registryKeys: Set<string>
}
const seedRecovery = new WeakMap<NodeJS.ProcessEnv, SeedRecovery>()

function boundMergedWindowsPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  sourceEnv: NodeJS.ProcessEnv,
  lowPrioritySegments: readonly string[] = [],
  recoveryCandidates: readonly string[] = lowPrioritySegments
): string[] {
  if (platform !== 'win32') {
    return []
  }
  const keys = Object.keys(env).filter(
    (key) => key.toLowerCase() === 'path' && (env[key]?.length ?? 0) > WINDOWS_SAFE_PATH_MAX_CHARS
  )
  if (keys.length === 0) {
    return []
  }
  const effective = Object.fromEntries(
    Object.entries({ ...sourceEnv, ...env }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  )
  stripLegacyTerminalShimEnv(effective, platform)
  const pathKey = resolvePathEnvKey(env, platform, sourceEnv)
  const tracked = dedupeSegments(recoveryCandidates, normalizeWindowsPathSegmentKey)
  const before =
    tracked.length > 0
      ? new Set(
          splitPathSegments(effective[pathKey] ?? '', ';').map(normalizeWindowsPathSegmentKey)
        )
      : undefined
  boundWindowsPathEnv(effective, {
    platform,
    lowPriorityKeys: new Set(lowPrioritySegments.map(normalizeWindowsPathSegmentKey))
  })
  for (const key of keys) {
    if (effective[key] === undefined) {
      delete env[key]
    } else {
      env[key] = effective[key]
    }
  }
  if (!before) {
    return []
  }
  const after = new Set(
    splitPathSegments(env[pathKey] ?? '', ';').map(normalizeWindowsPathSegmentKey)
  )
  return tracked.filter((segment) => {
    const key = normalizeWindowsPathSegmentKey(segment)
    return before.has(key) && !after.has(key)
  })
}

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

export function mergeWindowsPathSegments(
  env: NodeJS.ProcessEnv,
  persistedSegments: string[],
  platform: NodeJS.Platform,
  sourceEnv: NodeJS.ProcessEnv
): void {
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
  const previous = platform === 'win32' ? seedRecovery.get(env) : undefined
  const owned =
    previous?.pathKey === pathKey && previous.path === env[pathKey] ? previous : undefined
  const registryKeys = new Set(
    [...(owned?.registryKeys ?? [])].filter((key) => appendOnlyKeys.has(key))
  )
  for (const segment of persistedSegments.filter(isAppendOnly)) {
    registryKeys.add(segmentKey(segment))
  }
  const recovered = (owned?.dropped ?? []).filter(
    (segment) => isAppendOnly(segment) && !registryKeys.has(segmentKey(segment))
  )
  if (recovered.length > 0) {
    currentSegments.push(...recovered)
    env[pathKey] = currentSegments.join(pathDelimiter)
  }
  const finish = (appended: string[], tracked = appended): void => {
    const dropped = boundMergedWindowsPath(env, platform, sourceEnv, appended, tracked).filter(
      (segment) => !registryKeys.has(segmentKey(segment))
    )
    if (platform === 'win32' && (dropped.length > 0 || registryKeys.size > 0)) {
      seedRecovery.set(env, { pathKey, path: env[pathKey], dropped, registryKeys })
    } else {
      seedRecovery.delete(env)
    }
  }
  if (
    platform === 'win32' &&
    env[pathKey] === undefined &&
    currentPath.length > WINDOWS_SAFE_PATH_MAX_CHARS
  ) {
    env[pathKey] = currentPath
  }

  if (persistedSegments.length === 0) {
    finish([], currentSegments.filter(isAppendOnly))
    return
  }

  const persisted = dedupeSegments(persistedSegments, segmentKey)
  const persistedKeys = new Set(persisted.map(segmentKey))
  // Why: keep launch-time and Orca-injected entries that have no persisted position.
  const injected = dedupeSegments(
    currentSegments.filter((segment) => !persistedKeys.has(segmentKey(segment))),
    segmentKey
  )
  // Why: append-only seeds must not outrank the user PATH on re-merge either (#64287).
  const appended = injected.filter(isAppendOnly)
  const merged = [
    ...injected.filter((segment) => !isAppendOnly(segment)),
    ...persisted,
    ...appended
  ].join(pathDelimiter)

  if (merged !== currentPath) {
    env[pathKey] = merged
  }
  finish(appended)
}
