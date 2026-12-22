export function orderPRWatchOutcome<T>(
  outcomes: Map<string, Promise<unknown>>,
  prKey: string,
  run: () => Promise<T>
): Promise<T> {
  const result = (outcomes.get(prKey) ?? Promise.resolve()).then(run)
  const settled = result
    .catch(() => {})
    .finally(() => {
      if (outcomes.get(prKey) === settled) {
        outcomes.delete(prKey)
      }
    })
  outcomes.set(prKey, settled)
  return result
}

export function createPRWatchUpdateQueue() {
  const pending = new Map<string, Promise<void>>()
  let sweep = Promise.resolve()
  // Only the chat sweep needs every PR lane because it reconciles all watch owners.
  return (keys: readonly string[] | 'all', update: () => void | Promise<void>): Promise<void> => {
    const dependencies =
      keys === 'all' ? [...pending.values()] : keys.map((key) => pending.get(key))
    const result = Promise.all([sweep, ...dependencies]).then(update)
    const settled = result
      .catch(() => {})
      .finally(() => {
        if (keys !== 'all') {
          for (const key of keys) {
            if (pending.get(key) === settled) {
              pending.delete(key)
            }
          }
        }
      })
    if (keys === 'all') {
      sweep = settled
    } else {
      for (const key of keys) {
        pending.set(key, settled)
      }
    }
    return result
  }
}
