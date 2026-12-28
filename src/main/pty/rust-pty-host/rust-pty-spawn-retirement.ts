const spawnRetirementByError = new WeakMap<object, Promise<void>>()

/** Normalizes any thrown/abort value to an object error so its retirement promise is never lost. */
export function attachPtySpawnRetirement(error: unknown, retirement: Promise<void>): object {
  const normalized =
    error !== null && (typeof error === 'object' || typeof error === 'function')
      ? error
      : new Error(String(error), { cause: error })
  spawnRetirementByError.set(normalized, retirement)
  return normalized
}

/** Returns the bridge retirement promise for an aborted/timed-out Rust PTY spawn, if any. */
export function takePtySpawnRetirement(error: unknown): Promise<void> | undefined {
  if (error === null || (typeof error !== 'object' && typeof error !== 'function')) {
    return undefined
  }
  const retirement = spawnRetirementByError.get(error)
  if (retirement) {
    spawnRetirementByError.delete(error)
  }
  return retirement
}
