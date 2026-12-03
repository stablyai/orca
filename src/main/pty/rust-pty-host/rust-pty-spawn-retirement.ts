const spawnRetirementByError = new WeakMap<object, Promise<void>>()

export function attachPtySpawnRetirement(error: unknown, retirement: Promise<void>): void {
  if (error !== null && (typeof error === 'object' || typeof error === 'function')) {
    spawnRetirementByError.set(error, retirement)
  }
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
