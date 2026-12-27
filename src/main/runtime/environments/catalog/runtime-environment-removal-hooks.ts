// What runs around a server pairing's removal: just before a person removes it, while it still holds
// its credential, and after any path has removed it from the store.
import { isRelayedThroughAny } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { isKeptRuntimeHost } from './runtime-known-host-ids'

type RemovalHook = (environmentId: string) => Promise<void> | void
type OnRemoved = (environmentId: string) => void

let beforeRemoval: RemovalHook | null = null
let afterRemoval: RemovalHook | null = null
let forgetRemoved: ((isKept: (environmentId: string) => boolean) => Promise<void>) | null = null
const removedListeners = new Set<OnRemoved>()

export function setBeforeRuntimeEnvironmentRemoval(hook: RemovalHook | null): void {
  beforeRemoval = hook
}

/** Every removal path runs this once the store no longer holds the server. */
export function setAfterRuntimeEnvironmentRemoval(hook: RemovalHook | null): void {
  afterRemoval = hook
}

/** Drops what is stored for servers no longer kept, whoever removed them. */
export function setForgetRemovedRuntimeEnvironments(
  hook: ((isKept: (environmentId: string) => boolean) => Promise<void>) | null
): void {
  forgetRemoved = hook
}

/** `known` null: nothing proves a server removed. */
export async function forgetRemovedRuntimeEnvironments(
  known: ReadonlySet<string> | null
): Promise<void> {
  if (!known) {
    return
  }
  try {
    await forgetRemoved?.((id) => isKeptRuntimeHost(id, known) || isRelayedThroughAny(id, known))
  } catch (error) {
    console.warn('[runtime-environments] Forgetting removed servers failed:', error)
  }
}

/** Subscribe to paired-server removals so caches release removed environment entries in O(1). */
export function onRuntimeEnvironmentRemoved(listener: OnRemoved): () => void {
  removedListeners.add(listener)
  return () => {
    removedListeners.delete(listener)
  }
}

export function notifyRuntimeEnvironmentRemoved(environmentId: string): void {
  for (const listener of removedListeners) {
    try {
      listener(environmentId)
    } catch (error) {
      console.warn('[runtime-environments] Removal listener failed:', error)
    }
  }
}

/** A failure is logged, never thrown: the person's removal goes ahead. */
export async function runBeforeRuntimeEnvironmentRemoval(environmentId: string): Promise<void> {
  try {
    await beforeRemoval?.(environmentId)
  } catch (error) {
    console.warn('[runtime-environments] Work before removing a server pairing failed:', error)
  }
}

/** A failure is logged, never thrown: the removal is already done. */
export async function runAfterRuntimeEnvironmentRemoval(environmentId: string): Promise<void> {
  try {
    await afterRemoval?.(environmentId)
  } catch (error) {
    console.warn('[runtime-environments] Work after removing a server pairing failed:', error)
  }
}
