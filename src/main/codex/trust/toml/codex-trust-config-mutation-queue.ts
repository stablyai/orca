import { AsyncLocalStorage } from 'node:async_hooks'
import { basename } from 'node:path'
import { getLocalWindowsWslPathIdentity } from '../../../../shared/file-access/wsl-path-aliases'
import { resolvePromotionWriteTargetAsync } from '../../configuration/settings/config-settings-promotion-write-target'

const tailByTomlPath = new Map<string, Promise<void>>()
// Preserve lane ownership across awaits so nested installer calls cannot deadlock.
const heldKeys = new AsyncLocalStorage<ReadonlyMap<string, { active: boolean }>>()

/** Serialize Orca mutations per config file; Codex grant RPCs hold no lane. */
export async function runExclusivelyForCodexTrustConfig<T>(
  tomlPath: string,
  run: () => Promise<T>
): Promise<T> {
  const identity = getLocalWindowsWslPathIdentity(tomlPath)
  const spelledKey = identity.aliasComparisonPath
  const held = heldKeys.getStore()
  if (held?.get(spelledKey)?.active) {
    return run()
  }
  // UNC identity is lexical so resolving the queue key cannot wake a stopped distro.
  const target =
    !identity.isWslUnc && basename(tomlPath) === 'config.toml'
      ? await resolvePromotionWriteTargetAsync(tomlPath).catch(() => null)
      : null
  const key = target ? getLocalWindowsWslPathIdentity(target.path).aliasComparisonPath : spelledKey
  if (held?.get(key)?.active) {
    return run()
  }
  const owned = new Map(held)
  const lease = { active: true }
  owned.set(spelledKey, lease)
  owned.set(key, lease)
  const enter = (): Promise<T> =>
    heldKeys.run(owned, async () => {
      try {
        return await run()
      } finally {
        lease.active = false
      }
    })
  // Keep the spelling reserved even when its symlink is retargeted during a transaction.
  const keys = spelledKey === key ? [key] : [spelledKey, key]
  const previous = keys
    .map((path) => tailByTomlPath.get(path))
    .filter((tail): tail is Promise<void> => tail !== undefined)
  const result = Promise.all(previous).then(enter)
  const tail = result.then(
    () => undefined,
    () => undefined
  )
  for (const path of keys) {
    tailByTomlPath.set(path, tail)
  }
  void tail.then(() => {
    for (const path of keys) {
      if (tailByTomlPath.get(path) === tail) {
        tailByTomlPath.delete(path)
      }
    }
  })
  return result
}
