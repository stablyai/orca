import { AsyncLocalStorage } from 'node:async_hooks'

// Serializes every operation that moves profile data between stores (a profile
// switch, a cross-profile project transfer). Without it a transfer can read the
// target's active state, then a switch can commit the index mid-transfer, and
// the two write to different profiles' databases.
let exclusiveChain: Promise<void> = Promise.resolve()
let profileRelaunchPending = false
const profileStoreOperation = new AsyncLocalStorage<boolean>()

export function sealProfileStoreOperationsForRelaunch(): void {
  profileRelaunchPending = true
}

export function runExclusiveProfileStoreOperation<T>(operation: () => Promise<T>): Promise<T> {
  if (profileStoreOperation.getStore()) {
    return Promise.reject(new Error('orca_profile_store_operation_reentered'))
  }
  const run = exclusiveChain.then(() => {
    if (profileRelaunchPending) {
      throw new Error('orca_profile_relaunch_pending')
    }
    return profileStoreOperation.run(true, operation)
  })
  // Keep the chain alive even if this operation fails, so the next queued call still runs.
  exclusiveChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}
