import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isWslSharePath } from '../../../wsl/filesystem/wsl-share-path-resolution'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { AsyncLocalStorage } from 'node:async_hooks'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'

import { dedupeInFlightRun } from '../../../runtime/concurrency/in-flight-run-dedupe'

const resolvingKeys = new Map<string, Promise<string>>()
const tailByTomlPath = new Map<string, Promise<void>>()
// Preserve lane ownership across awaits so nested installer calls cannot deadlock.
const heldKeys = new AsyncLocalStorage<ReadonlySet<string>>()

/** Serialize Orca mutations per config file; Codex grant RPCs hold no lane. */
export async function runExclusivelyForCodexTrustConfig<T>(
  tomlPath: string,
  run: () => Promise<T>
): Promise<T> {
  const spelling = normalizeRuntimePathForComparison(tomlPath)
  const key = await dedupeInFlightRun(resolvingKeys, spelling, () =>
    configLockKey(tomlPath, spelling)
  )
  const held = heldKeys.getStore()
  if (held?.has(key)) {
    return run()
  }
  const owned = new Set(held ?? [])
  owned.add(key)
  const enter = (): Promise<T> => heldKeys.run(owned, run)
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

async function configLockKey(path: string, spelling: string): Promise<string> {
  // Resolving UNC entries before a WSL writer's stopped-distro check can start the distro.
  if (isWslSharePath(path)) {
    return spelling
  }
  try {
    return normalizeRuntimePathForComparison(await realpath(path))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      try {
        // A seeded file shares the key of its physical parent even before it exists.
        return normalizeRuntimePathForComparison(
          join(await realpath(dirname(path)), basename(path))
        )
      } catch {
        // The writer owns error handling for an absent or unreadable parent.
      }
    }
    return spelling
  }
}
