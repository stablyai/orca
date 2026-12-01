const pending = new Set<Promise<unknown>>()
let paused = false

/** Every invoke, including lazy handlers and runtime RPC, joins the outgoing write barrier. */
export function runProfileOperation<T>(operation: () => T): T {
  if (paused) {
    throw new Error('orca_profile_switch_pending')
  }
  const result = operation()
  if (result instanceof Promise) {
    trackProfileOperation(result)
  }
  return result
}

/** Finite child work must finish even when its IPC reply is deliberately fire-and-forget. */
export function trackProfileOperation<T>(operation: Promise<T>): Promise<T> {
  pending.add(operation)
  void operation.then(
    () => pending.delete(operation),
    () => pending.delete(operation)
  )
  return operation
}

export function pauseProfileOperations(): { drained: Promise<void>; resume: () => void } {
  paused = true
  return {
    drained: (async () => {
      while (pending.size > 0) {
        await Promise.allSettled(pending)
      }
    })(),
    resume: () => {
      paused = false
    }
  }
}
