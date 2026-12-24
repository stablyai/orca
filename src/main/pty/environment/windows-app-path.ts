import { homedir } from 'node:os'
import { expandWindowsEnvironmentVariables } from '../../../shared/shell/launch/windows-environment-expansion'
import { getWindowsAppendOnlySeedDirectories } from '../../../shared/shell/command-resolution/windows-append-only-seed-dirs'
import {
  boundWindowsPathEnv,
  normalizeWindowsPathSegmentKey,
  WINDOWS_SAFE_PATH_MAX_CHARS
} from '../../../shared/shell/launch/windows-path-budget'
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
  const segmentKey = normalizeWindowsPathSegmentKey
  const eligible = new Set(getWindowsAppendOnlySeedDirectories(homedir()).map(segmentKey))
  const authoritativeKeys = new Set(
    [...(owned?.authoritativeKeys ?? [])].filter((key) => eligible.has(key))
  )
  for (const segment of options.authoritativeSegments ?? []) {
    const key = segmentKey(segment)
    if (eligible.has(key)) {
      authoritativeKeys.add(key)
    }
  }
  const current =
    pathValue ?? expandWindowsEnvironmentVariables(sourceEnv[pathKey] ?? '', sourceEnv)
  const present = owned?.dropped.length ? new Set(current.split(';').map(segmentKey)) : undefined
  const recovered = (owned?.dropped ?? []).filter(
    (segment) =>
      eligible.has(segmentKey(segment)) &&
      !authoritativeKeys.has(segmentKey(segment)) &&
      !present?.has(segmentKey(segment))
  )
  let next = recovered.length ? [current, ...recovered].filter(Boolean).join(';') : pathValue
  if (
    next === undefined &&
    (current.length > WINDOWS_SAFE_PATH_MAX_CHARS ||
      (env[pathKey]?.length ?? 0) > WINDOWS_SAFE_PATH_MAX_CHARS)
  ) {
    next = current
  }
  const keys = Object.keys(env).filter(
    (key) => key.toLowerCase() === 'path' && (env[key]?.length ?? 0) > WINDOWS_SAFE_PATH_MAX_CHARS
  )
  if (next !== undefined) {
    keys.push(pathKey)
  }
  let dropped: string[] = []
  let fitted = false
  const priorDiscovery = getRecordedWindowsDiscoveryPaths(env)
  const unbudgetedPaths = new Map<string, string>()
  const fittedPaths = new Map<string, string>()
  const priorUnbudgeted =
    pathValue === undefined && priorDiscovery?.fitted.get(pathKey) === originalPath
      ? priorDiscovery?.unbudgeted.get(pathKey)
      : undefined
  if (
    (next?.length ?? 0) > WINDOWS_SAFE_PATH_MAX_CHARS ||
    recovered.length ||
    keys.some((key) => (env[key]?.length ?? 0) > WINDOWS_SAFE_PATH_MAX_CHARS)
  ) {
    fitted = true
    const effective = Object.fromEntries(
      Object.entries({ ...sourceEnv, ...env }).filter(
        (entry): entry is [string, string] => entry[1] !== undefined
      )
    )
    if (next !== undefined) {
      effective[pathKey] = next
    }
    stripLegacyTerminalShimEnv(effective, platform)
    const fullByKey = new Map<string, string>()
    for (const key of new Set(keys)) {
      const value = effective[key]
      if (value !== undefined) {
        fullByKey.set(
          key,
          key === pathKey && priorUnbudgeted !== undefined
            ? [priorUnbudgeted, ...recovered].filter(Boolean).join(';')
            : value
        )
      }
    }
    const candidates = [
      ...new Map(
        (effective[pathKey] ?? '')
          .split(';')
          .filter(
            (segment) =>
              eligible.has(segmentKey(segment)) && !authoritativeKeys.has(segmentKey(segment))
          )
          .map((segment) => [segmentKey(segment), segment])
      ).values()
    ]
    boundWindowsPathEnv(effective, {
      platform,
      lowPriorityKeys: new Set(
        [...(options.lowPrioritySegments ?? []), ...recovered].map(segmentKey)
      )
    })
    for (const key of keys) {
      if (key !== pathKey) {
        if (effective[key] === undefined) {
          delete env[key]
        } else {
          env[key] = effective[key]
        }
      }
    }
    next = effective[pathKey]
    for (const [key, full] of fullByKey) {
      const bounded = effective[key]
      if (bounded !== undefined && bounded !== full) {
        unbudgetedPaths.set(key, full)
        fittedPaths.set(key, bounded)
      }
    }
    const retained = new Set((next ?? '').split(';').map(segmentKey))
    dropped = candidates.filter((segment) => !retained.has(segmentKey(segment)))
  }
  if (next !== undefined) {
    env[pathKey] = next
  } else if (fitted) {
    delete env[pathKey]
  }
  if (priorDiscovery) {
    for (const [key, full] of priorDiscovery.unbudgeted) {
      if (
        !unbudgetedPaths.has(key) &&
        env[key] === priorDiscovery.fitted.get(key) &&
        (key !== pathKey || (!fitted && env[pathKey] === originalPath))
      ) {
        unbudgetedPaths.set(key, full)
        fittedPaths.set(key, env[key] ?? '')
      }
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
  const retained = new Set((env[pathKey] ?? '').split(';').map(segmentKey))
  return recovered.filter((segment) => retained.has(segmentKey(segment)))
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
