// What runs around a server pairing's removal: just before a person removes it, while it still holds
// its credential, and after any path has removed it from the store.
type RemovalHook = (environmentId: string) => Promise<void> | void

let beforeRemoval: RemovalHook | null = null
let afterRemoval: RemovalHook | null = null

export function setBeforeRuntimeEnvironmentRemoval(hook: RemovalHook | null): void {
  beforeRemoval = hook
}

/** Every removal path runs this once the store no longer holds the server. */
export function setAfterRuntimeEnvironmentRemoval(hook: RemovalHook | null): void {
  afterRemoval = hook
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
