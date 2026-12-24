import { describe, expect, it, vi } from 'vitest'
import {
  awaitUploadAdmission,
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

  it('admission re-checks after one transfer settles instead of draining every transfer', async () => {
    const states = new Map<string, { status: string }>([['/tmp/step.png', { status: 'uploading' }]])
    const superseded = Promise.withResolvers<string>()
    const current = Promise.withResolvers<string>()
    trackStagedUploadTransfer('/tmp/step.png', superseded.promise)
    trackStagedUploadTransfer('/tmp/step.png', current.promise)
    const admitted = vi.fn()
    void awaitUploadAdmission('/tmp/step.png', states).then(admitted)
    // The superseding attempt ends (state leaves uploading) while the old transfer is pending.
    states.set('/tmp/step.png', { status: 'failed' })
    superseded.resolve('old')
    await vi.waitFor(() => expect(admitted).toHaveBeenCalledTimes(1))
    current.resolve('new')
  })
})
