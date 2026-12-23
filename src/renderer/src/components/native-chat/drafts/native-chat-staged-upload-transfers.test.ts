import { describe, expect, it, vi } from 'vitest'
import {
  stagedUploadTransfer,
  trackStagedUploadTransfer
} from './native-chat-staged-upload-transfers'

describe('staged upload transfer tracking', () => {
  it('waits for every overlapping transfer of one path, not only the latest', async () => {
    const first = Promise.withResolvers<string>()
    const second = Promise.withResolvers<string>()
    trackStagedUploadTransfer('/tmp/overlap.png', first.promise)
    const settled = vi.fn()
    void stagedUploadTransfer('/tmp/overlap.png').then(settled)
    // A second target starts for the same path while the first is still transferring.
    trackStagedUploadTransfer('/tmp/overlap.png', second.promise)
    first.resolve('a')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).not.toHaveBeenCalled()
    second.resolve('b')
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1))
  })
})
