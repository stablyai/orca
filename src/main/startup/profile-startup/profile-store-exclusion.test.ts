import { describe, expect, it, vi } from 'vitest'
import {
  runExclusiveProfileStoreOperation,
  sealProfileStoreOperationsForRelaunch
} from './profile-store-exclusion'

// Re-entry must fail rather than retain a persistence lock that no caller can release.
describe('profile store exclusion', () => {
  it('rejects re-entry instead of deadlocking the outgoing store operation', async () => {
    vi.useFakeTimers()
    try {
      const nested = runExclusiveProfileStoreOperation(() =>
        runExclusiveProfileStoreOperation(async () => 'nested')
      )
      const deadline = Promise.withResolvers<string>()
      setTimeout(() => deadline.resolve('deadlocked'), 20)
      const result = Promise.race([
        nested.then(
          () => 'unexpected success',
          (error: unknown) => (error instanceof Error ? error.message : 'unknown failure')
        ),
        deadline.promise
      ])
      await vi.advanceTimersByTimeAsync(20)
      expect(await result).toBe('orca_profile_store_operation_reentered')
    } finally {
      vi.useRealTimers()
    }
  })

  it('can release an abandoned relaunch seal without releasing a newer seal', async () => {
    const unsealOld = sealProfileStoreOperationsForRelaunch()
    const unsealNew = sealProfileStoreOperationsForRelaunch()
    unsealOld()
    await expect(runExclusiveProfileStoreOperation(async () => 'unsafe')).rejects.toThrow(
      'orca_profile_relaunch_pending'
    )
    unsealNew()
    await expect(runExclusiveProfileStoreOperation(async () => 'writable')).resolves.toBe(
      'writable'
    )
  })
})
