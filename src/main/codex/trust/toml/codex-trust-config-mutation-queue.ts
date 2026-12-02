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
  const previous = tailByTomlPath.get(key) ?? Promise.resolve()
  // A rejected predecessor must not cancel the queue.
  const result = previous.then(enter, enter)
  const tail = result.then(
    () => undefined,
    () => undefined
  )
  tailByTomlPath.set(key, tail)
  void tail.then(() => {
    if (tailByTomlPath.get(key) === tail) {
      tailByTomlPath.delete(key)
    }
  })
  return result
}
