import { firstWindowsPathKey } from '../../../shared/shell/launch/windows-path-budget'

type DiscoveryPathRecord = {
  unbudgeted: Map<string, string>
  fitted: Map<string, string>
}

const discoveryPaths = new WeakMap<NodeJS.ProcessEnv, DiscoveryPathRecord>()

export function recordWindowsDiscoveryPaths(
  env: NodeJS.ProcessEnv,
  unbudgeted: Map<string, string>,
  fitted: Map<string, string>
): void {
  if (unbudgeted.size === 0) {
    discoveryPaths.delete(env)
    return
  }
  discoveryPaths.set(env, { unbudgeted: new Map(unbudgeted), fitted: new Map(fitted) })
}

export function copyWindowsDiscoveryPaths(
  source: NodeJS.ProcessEnv,
  target: NodeJS.ProcessEnv
): void {
  const record = discoveryPaths.get(source)
  if (!record) {
    return
  }
  const unbudgeted = new Map<string, string>()
  const fitted = new Map<string, string>()
  for (const [key, full] of record.unbudgeted) {
    const expected = record.fitted.get(key)
    if (expected !== undefined && target[key] === expected) {
      unbudgeted.set(key, full)
      fitted.set(key, expected)
    }
  }
  recordWindowsDiscoveryPaths(target, unbudgeted, fitted)
}

export function getRecordedWindowsDiscoveryPaths(
  env: NodeJS.ProcessEnv
): DiscoveryPathRecord | undefined {
  return discoveryPaths.get(env)
}

export function readWindowsDiscoveryPath(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> | undefined,
  platform: NodeJS.Platform = process.platform,
  explicitPathKey?: string
): string | undefined {
  if (!env) {
    return undefined
  }
  if (platform !== 'win32') {
    return env[explicitPathKey ?? 'PATH']
  }
  const pathKey = explicitPathKey ?? firstWindowsPathKey(env)
  if (!pathKey) {
    return undefined
  }
  const current = env[pathKey]
  const record = discoveryPaths.get(env)
  const unbudgeted = record?.unbudgeted.get(pathKey)
  return unbudgeted !== undefined && record?.fitted.get(pathKey) === current ? unbudgeted : current
}

/** Shallow copy with the unbudgeted Windows PATH for in-process discovery only (never child spawns). */
export function withWindowsDiscoveryPath<
  T extends NodeJS.ProcessEnv | Record<string, string | undefined>
>(env: T | undefined, platform: NodeJS.Platform = process.platform): T | undefined {
  if (!env || platform !== 'win32') {
    return env
  }
  const pathKey = firstWindowsPathKey(env)
  if (!pathKey) {
    return env
  }
  const discoveryPath = readWindowsDiscoveryPath(env, platform, pathKey)
  return discoveryPath !== undefined && discoveryPath !== env[pathKey]
    ? { ...env, [pathKey]: discoveryPath }
    : env
}

/** Propagate unbudgeted Windows discovery metadata across env copies when PATH is unchanged. */
export function inheritWindowsDiscoveryPath(
  source: NodeJS.ProcessEnv | Record<string, string | undefined> | undefined,
  target: NodeJS.ProcessEnv | Record<string, string | undefined> | undefined,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'win32' || !source || !target || source === target) {
    return
  }
  const record = discoveryPaths.get(source)
  const sourcePathKey = firstWindowsPathKey(source)
  if (!record || !sourcePathKey) {
    return
  }
  const sourceCurrent = source[sourcePathKey]
  const unbudgeted = record.unbudgeted.get(sourcePathKey)
  if (
    sourceCurrent === undefined ||
    unbudgeted === undefined ||
    record.fitted.get(sourcePathKey) !== sourceCurrent
  ) {
    return
  }
  const targetPathKey = firstWindowsPathKey(target)
  if (!targetPathKey || target[targetPathKey] !== sourceCurrent) {
    return
  }
  const existing = discoveryPaths.get(target)
  const nextUnbudgeted = new Map<string, string>()
  const nextFitted = new Map<string, string>()
  if (existing) {
    for (const [key, full] of existing.unbudgeted) {
      const expected = existing.fitted.get(key)
      if (expected !== undefined && target[key] === expected) {
        nextUnbudgeted.set(key, full)
        nextFitted.set(key, expected)
      }
    }
  }
  nextUnbudgeted.set(targetPathKey, unbudgeted)
  nextFitted.set(targetPathKey, sourceCurrent)
  discoveryPaths.set(target, { unbudgeted: nextUnbudgeted, fitted: nextFitted })
}
