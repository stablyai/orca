import { describe, expect, it, vi } from 'vitest'

import type { PendingProfileStateFlushOptions } from '../persistence/loading-store/profile-writing/profile-state-flush-lifetime'
import { preserveStateBeforeUpdateRestart } from './update-restart-preservation'

type FlushMock = ReturnType<
  typeof vi.fn<(options?: PendingProfileStateFlushOptions) => Promise<void>>
>

// The auth-preservation drain also flushes; count only the full-checkpoint calls.
function checkpointCalls(flush: FlushMock) {
  return flush.mock.calls.filter(([options]) => options?.fullCheckpoint === true)
}

describe('preserveStateBeforeUpdateRestart', () => {
  it('continues when the checkpoint keeps failing, so update install is not aborted', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    const store = {
      flushPendingOrThrowAsync: vi
        .fn<(options?: PendingProfileStateFlushOptions) => Promise<void>>()
        .mockRejectedValue(new Error('disk full'))
    }

    const preservation = preserveStateBeforeUpdateRestart({ codexRuntimeHome: null, store })
    await vi.runAllTimersAsync()

    await expect(preservation).resolves.toBeUndefined()
    expect(checkpointCalls(store.flushPendingOrThrowAsync)).toHaveLength(2)
    vi.useRealTimers()
  })

  it('recovers unsaved state when the retry succeeds', async () => {
    vi.useFakeTimers()
    const store = {
      flushPendingOrThrowAsync: vi
        .fn<(options?: PendingProfileStateFlushOptions) => Promise<void>>()
        .mockImplementation((options) => {
          // mock.calls records the in-flight call, so length 1 means this is the first checkpoint.
          const isFirstCheckpoint =
            options?.fullCheckpoint === true &&
            checkpointCalls(store.flushPendingOrThrowAsync).length === 1
          return isFirstCheckpoint
            ? Promise.reject(new Error('transient'))
            : Promise.resolve(undefined)
        })
    }

    const preservation = preserveStateBeforeUpdateRestart({ codexRuntimeHome: null, store })
    await vi.runAllTimersAsync()

    await expect(preservation).resolves.toBeUndefined()
    expect(checkpointCalls(store.flushPendingOrThrowAsync)).toHaveLength(2)
    vi.useRealTimers()
  })

  it('still resolves without retry when the checkpoint succeeds', async () => {
    const store = {
      flushPendingOrThrowAsync: vi
        .fn<(options?: PendingProfileStateFlushOptions) => Promise<void>>()
        .mockResolvedValue(undefined)
    }

    await expect(
      preserveStateBeforeUpdateRestart({ codexRuntimeHome: null, store })
    ).resolves.toBeUndefined()
    expect(checkpointCalls(store.flushPendingOrThrowAsync)).toHaveLength(1)
  })
})
