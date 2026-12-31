import { homedir } from 'node:os'
import { expandWindowsEnvironmentVariables } from '#shared/shell/launch/windows-environment-expansion'
import { getWindowsAppendOnlySeedDirectories } from '#shared/shell/command-resolution/windows-append-only-seed-dirs'
import {
  boundWindowsPathEnv,
  normalizeWindowsPathSegmentKey,
  WINDOWS_SAFE_PATH_MAX_CHARS
} from '#shared/shell/launch/windows-path-budget'
import { stripLegacyTerminalShimEnv } from '../shell-startup/legacy-terminal-shim-dir'
import {
  copyWindowsDiscoveryPaths,
  getRecordedWindowsDiscoveryPaths,
  recordWindowsDiscoveryPaths
} from './windows-discovery-path'
export {
  inheritWindowsDiscoveryPath,
  readWindowsDiscoveryPath,
  withWindowsDiscoveryPath
} from './windows-discovery-path'

type SeedRecovery = {
  owner: object
  pathKey: string
  path: string | undefined
  dropped: string[]
  authoritativeKeys: Set<string>
}
const seedRecovery = new WeakMap<NodeJS.ProcessEnv, SeedRecovery>()

export function windowsAppPathOwner(env: NodeJS.ProcessEnv): object | undefined {
  const record = seedRecovery.get(env)
  return record &&
    record.pathKey === resolvePathEnvKey(env, 'win32') &&
    record.path === env[record.pathKey]
    ? record.owner
    : undefined
}

export function createWindowsAppPathSnapshot(
  env: NodeJS.ProcessEnv,
  sourceEnv = env
): Record<string, string> {
  const snapshot = Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
  const record = seedRecovery.get(sourceEnv)
  if (
    record &&
    windowsAppPathOwner(sourceEnv) === record.owner &&
    resolvePathEnvKey(snapshot, 'win32', sourceEnv) === record.pathKey &&
    (snapshot[record.pathKey] ?? sourceEnv[record.pathKey]) === record.path
  ) {
    if (record.path !== undefined && snapshot[record.pathKey] === undefined) {
      snapshot[record.pathKey] = expandWindowsEnvironmentVariables(record.path, {
        ...sourceEnv,
        ...snapshot
      })
    }
    seedRecovery.set(snapshot, {
      ...record,
      path: snapshot[record.pathKey],
      owner: {},
      dropped: [...record.dropped],
      authoritativeKeys: new Set(record.authoritativeKeys)
    })
  }
  copyWindowsDiscoveryPaths(sourceEnv, snapshot)
  return snapshot
}

const segmentKey = normalizeWindowsPathSegmentKey

function segmentKeysOf(path: string | undefined): Set<string> {
  return new Set((path ?? '').split(';').map(segmentKey))
}

function joinSegments(segments: readonly string[]): string {
  return segments.filter(Boolean).join(';')
}

function isTooLong(path: string | undefined): boolean {
  return (path?.length ?? 0) > WINDOWS_SAFE_PATH_MAX_CHARS
}

/** Decides which seed directories dropped by an earlier call go back at the end of `current`. */
function planSeedRecovery(
  owned: SeedRecovery | undefined,
  current: string,
  authoritativeSegments: readonly string[]
): {
  authoritativeKeys: Set<string>
  isBackfillSeed: (segment: string) => boolean
  recovered: string[]
} {
  const seedKeys = new Set(getWindowsAppendOnlySeedDirectories(homedir()).map(segmentKey))
  const authoritativeKeys = new Set(
    [...(owned?.authoritativeKeys ?? []), ...authoritativeSegments.map(segmentKey)].filter((key) =>
      seedKeys.has(key)
    )
  )
  const isBackfillSeed = (segment: string): boolean =>
    seedKeys.has(segmentKey(segment)) && !authoritativeKeys.has(segmentKey(segment))
  const dropped = owned?.dropped.filter(isBackfillSeed) ?? []
  const present = segmentKeysOf(dropped.length > 0 ? current : '')
  return {
    authoritativeKeys,
    isBackfillSeed,
    recovered: dropped.filter((segment) => !present.has(segmentKey(segment)))
  }
}

function droppedSegments(full: string | undefined, fitted: string | undefined): string[] {
  const kept = segmentKeysOf(fitted)
  const dropped = (full ?? '').split(';').filter((segment) => !kept.has(segmentKey(segment)))
  return [...new Map(dropped.map((segment) => [segmentKey(segment), segment])).values()]
}

/** The child env with `wanted` as its PATH and legacy shims removed, before and after shortening. */
function fitPathEnv(
  env: NodeJS.ProcessEnv,
  sourceEnv: NodeJS.ProcessEnv,
  pathKey: string,
  wanted: string | undefined,
  lowPrioritySegments: readonly string[]
): { full: Record<string, string>; fitted: Record<string, string> } {
  const full = Object.fromEntries(
    Object.entries({ ...sourceEnv, ...env }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  )
  if (wanted !== undefined) {
    full[pathKey] = wanted
  }
  stripLegacyTerminalShimEnv(full, 'win32')
  const fitted = { ...full }
  boundWindowsPathEnv(fitted, {
    platform: 'win32',
    lowPriorityKeys: new Set(lowPrioritySegments.map(segmentKey))
  })
  return { full, fitted }
}

function setOrDelete(env: NodeJS.ProcessEnv, key: string, value: string | undefined): void {
  if (value === undefined) {
    delete env[key]
  } else {
    env[key] = value
  }
}

export function applyWindowsAppPath(
  env: NodeJS.ProcessEnv,
  pathValue: string | undefined,
  options: {
    platform?: NodeJS.Platform
    owner?: object | null
    sourceEnv?: NodeJS.ProcessEnv
    authoritativeSegments?: readonly string[]
    lowPrioritySegments?: readonly string[]
  } = {}
): string[] {
  const platform = options.platform ?? process.platform
  const sourceEnv = options.sourceEnv ?? env
  const pathKey = resolvePathEnvKey(env, platform, sourceEnv)
  if (platform !== 'win32') {
    if (pathValue !== undefined && env[pathKey] !== pathValue) {
      env[pathKey] = pathValue
    }
    return []
  }
  const previous = seedRecovery.get(env)
  const owner = options.owner === undefined ? windowsAppPathOwner(env) : options.owner
  const owned = owner === previous?.owner ? previous : undefined
  const originalPath = env[pathKey]

  const current =
    pathValue ?? expandWindowsEnvironmentVariables(sourceEnv[pathKey] ?? '', sourceEnv)
  const { authoritativeKeys, isBackfillSeed, recovered } = planSeedRecovery(
    owned,
    current,
    options.authoritativeSegments ?? []
  )
  let wanted = pathValue
  if (recovered.length > 0) {
    wanted = joinSegments([current, ...recovered])
  } else if (isTooLong(current) || isTooLong(originalPath)) {
    wanted = current
  }

  const longAliases = Object.keys(env).filter(
    (key) => key.toLowerCase() === 'path' && isTooLong(env[key])
  )
  const fit =
    isTooLong(wanted) || recovered.length > 0 || longAliases.length > 0
      ? fitPathEnv(env, sourceEnv, pathKey, wanted, [
          ...(options.lowPrioritySegments ?? []),
          ...recovered
        ])
      : undefined

  const priorDiscovery = getRecordedWindowsDiscoveryPaths(env)
  const unbudgetedPaths = new Map<string, string>()
  const fittedPaths = new Map<string, string>()
  let dropped: string[] = []
  if (fit) {
    const priorUnbudgeted =
      pathValue === undefined && priorDiscovery?.fitted.get(pathKey) === originalPath
        ? priorDiscovery?.unbudgeted.get(pathKey)
        : undefined
    for (const key of wanted === undefined ? longAliases : [...longAliases, pathKey]) {
      const unbudgeted =
        key === pathKey && priorUnbudgeted !== undefined
          ? joinSegments([priorUnbudgeted, ...recovered])
          : fit.full[key]
      const fitted = fit.fitted[key]
      if (unbudgeted !== undefined && fitted !== undefined && fitted !== unbudgeted) {
        unbudgetedPaths.set(key, unbudgeted)
        fittedPaths.set(key, fitted)
      }
    }
    dropped = droppedSegments(fit.full[pathKey], fit.fitted[pathKey]).filter(isBackfillSeed)

    for (const key of longAliases.filter((alias) => alias !== pathKey)) {
      setOrDelete(env, key, fit.fitted[key])
    }
    setOrDelete(env, pathKey, fit.fitted[pathKey])
  } else if (wanted !== undefined) {
    env[pathKey] = wanted
  }

  // A path this call left alone keeps the unbudgeted value recorded for it earlier.
  for (const [key, unbudgeted] of priorDiscovery?.unbudgeted ?? []) {
    if (
      !unbudgetedPaths.has(key) &&
      env[key] === priorDiscovery?.fitted.get(key) &&
      (key !== pathKey || (!fit && env[pathKey] === originalPath))
    ) {
      unbudgetedPaths.set(key, unbudgeted)
      fittedPaths.set(key, env[key] ?? '')
    }
  }
  recordWindowsDiscoveryPaths(env, unbudgetedPaths, fittedPaths)
  if (previous || dropped.length || authoritativeKeys.size || env[pathKey] !== originalPath) {
    seedRecovery.set(env, {
      owner: owned?.owner ?? {},
      pathKey,
      path: env[pathKey],
      dropped,
      authoritativeKeys
    })
  }
  if (recovered.length === 0) {
    return []
  }
  const kept = segmentKeysOf(env[pathKey])
  return recovered.filter((segment) => kept.has(segmentKey(segment)))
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
