// What must run while a server pairing still holds its credential, just before a person removes it.
type BeforeRemoval = (environmentId: string) => Promise<void>
type OnRemoved = (environmentId: string) => void

let beforeRemoval: BeforeRemoval | null = null
const removedListeners = new Set<OnRemoved>()

export function setBeforeRuntimeEnvironmentRemoval(hook: BeforeRemoval | null): void {
  beforeRemoval = hook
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
