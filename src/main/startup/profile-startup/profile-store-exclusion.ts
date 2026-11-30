// Serializes every operation that moves profile data between stores (a profile
// switch, a cross-profile project transfer). Without it a transfer can read the
// target's active state, then a switch can commit the index mid-transfer, and
// the two write to different profiles' databases.
let exclusiveChain: Promise<void> = Promise.resolve()

export function runExclusiveProfileStoreOperation<T>(operation: () => Promise<T>): Promise<T> {
  const run = exclusiveChain.then(operation)
  // Keep the chain alive even if this operation fails, so the next queued call still runs.
  exclusiveChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}
