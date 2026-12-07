import { AsyncLocalStorage } from 'node:async_hooks'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'

const tailByTomlPath = new Map<string, Promise<void>>()
// Preserve lane ownership across awaits so nested installer calls cannot deadlock.
const heldKeys = new AsyncLocalStorage<ReadonlySet<string>>()

/** Serialize Orca mutations per config file; Codex grant RPCs hold no lane. */
export function runExclusivelyForCodexTrustConfig<T>(
  tomlPath: string,
  run: () => Promise<T>
): Promise<T> {
  const key = normalizeRuntimePathForComparison(tomlPath)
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
  return result.finally(() => {
    if (tailByTomlPath.get(key) === tail) {
      tailByTomlPath.delete(key)
    }
  })
}

/** Synchronous callers defer while another task can write this config on a worker. */
export function isCodexTrustConfigMutationBusy(tomlPath: string): boolean {
  const key = normalizeRuntimePathForComparison(tomlPath)
  return tailByTomlPath.has(key) && !heldKeys.getStore()?.has(key)
}
