// SQLite writes are synchronous. Only the outer owner publishes effects, after COMMIT succeeds.
let pending: (() => void)[] | undefined

export function deferMailEffect(effect: () => void): boolean {
  if (!pending) {
    return false
  }
  pending.push(effect)
  return true
}

export function withCommittedMailEffects<T>(write: () => T): T {
  if (pending) {
    return write()
  }
  const effects: (() => void)[] = []
  pending = effects
  let result: T
  try {
    result = write()
  } finally {
    pending = undefined
  }
  for (const effect of effects) {
    try {
      effect()
    } catch (error) {
      console.warn('[orchestration] committed mail listener failed', error)
    }
  }
  return result
}
