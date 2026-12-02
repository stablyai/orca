import { AsyncLocalStorage } from 'node:async_hooks'
import { basename } from 'node:path'
import { getLocalWindowsWslPathIdentity } from '../../../../shared/file-access/wsl-path-aliases'
import { resolvePromotionWriteTargetAsync } from '../../configuration/settings/config-settings-promotion-write-target'

type Lease = { active: boolean }
type ResolvedConfig = { path: string; key: string; lease: Lease }
type ConfigPaths = [spelling: string, target: string][]

const tailByConfig = new Map<string, Promise<void>>()
const heldConfigs = new AsyncLocalStorage<ReadonlyMap<string, ResolvedConfig>>()

function pathKey(path: string): string {
  return getLocalWindowsWslPathIdentity(path).aliasComparisonPath
}

function heldConfig(path: string): ResolvedConfig | undefined {
  const config = heldConfigs.getStore()?.get(pathKey(path))
  return config?.lease.active ? config : undefined
}

export function getLockedCodexTrustConfigPath(path: string): string {
  return heldConfig(path)?.path ?? path
}

export function captureLockedCodexTrustConfigPaths(): ConfigPaths {
  return Array.from(heldConfigs.getStore() ?? []).flatMap(([spelling, config]) =>
    config.lease.active ? [[spelling, config.path]] : []
  )
}

/** Continue the caller's pinned paths on the trust worker while the caller owns the locks. */
export async function runWithLockedCodexTrustConfigPaths<T>(
  paths: ConfigPaths,
  run: () => Promise<T>
): Promise<T> {
  const lease = { active: true }
  const configs = new Map(
    paths.map(([spelling, path]) => [spelling, { path, key: pathKey(path), lease }])
  )
  try {
    return await heldConfigs.run(configs, run)
  } finally {
    lease.active = false
  }
}

export function runExclusivelyForCodexTrustConfig<T>(
  path: string,
  run: (target: string) => Promise<T>
): Promise<T> {
  return runExclusivelyForCodexTrustConfigs([path], () => run(getLockedCodexTrustConfigPath(path)))
}

export async function runExclusivelyForCodexTrustConfigs<T>(
  paths: readonly string[],
  run: () => Promise<T>
): Promise<T> {
  const lease = { active: true }
  const configs = new Map(heldConfigs.getStore())
  const resolved = await Promise.all(
    [...new Set(paths)].map(async (spelling) => {
      const existing = heldConfig(spelling)
      if (existing) {
        return [spelling, existing] as const
      }
      const identity = getLocalWindowsWslPathIdentity(spelling)
      // Resolving UNC here could start a stopped distro. Its guest operations share the UNC key.
      const path =
        !identity.isWslUnc && basename(spelling) === 'config.toml'
          ? (await resolvePromotionWriteTargetAsync(spelling)).path
          : spelling
      const key = pathKey(path)
      return [spelling, heldConfig(path) ?? { path, key, lease }] as const
    })
  )
  const keys = new Set<string>()
  for (const [spelling, config] of resolved) {
    configs.set(pathKey(spelling), config)
    configs.set(config.key, config)
    if (config.lease === lease) {
      keys.add(config.key)
    }
  }
  // Reserve all canonical targets together, without holding one while queuing for another.
  const previous = [...keys]
    .map((key) => tailByConfig.get(key))
    .filter((tail) => tail !== undefined)
  const result = Promise.all(previous).then(() => heldConfigs.run(configs, run))
  const tail = result.then(
    () => undefined,
    () => undefined
  )
  for (const key of keys) {
    tailByConfig.set(key, tail)
  }
  try {
    return await result
  } finally {
    lease.active = false
    for (const key of keys) {
      if (tailByConfig.get(key) === tail) {
        tailByConfig.delete(key)
      }
    }
  }
}
