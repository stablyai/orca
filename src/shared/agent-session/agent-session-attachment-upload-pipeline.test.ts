import { describe, expect, it } from 'vitest'
import {
  createAttachmentBatchSlotGate,
  createAttachmentChunkPipeline
} from './agent-session-attachment-upload-pipeline'
import { toRelayedWslHostEnvironmentId } from '../remote-runtime/relay/relayed-wsl-host-id'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function flushTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

describe('createAttachmentChunkPipeline', () => {
  it('preserves strict wire dispatch order across async prep while keeping windowSize replies in flight', async () => {
    const dispatchedOrder: number[] = []
    const prepGates = Array.from({ length: 5 }, deferred)
    const replyGates = Array.from({ length: 5 }, deferred)
    let activeReplies = 0
    let maxActiveReplies = 0
    const pipeline = createAttachmentChunkPipeline(async (_b64, offset, onDispatched) => {
      await prepGates[offset]!.promise
      dispatchedOrder.push(offset)
      onDispatched()
      activeReplies += 1
      maxActiveReplies = Math.max(maxActiveReplies, activeReplies)
      await replyGates[offset]!.promise
      activeReplies -= 1
    }, 4)

    // Even if chunk 1's prep is already ready while chunk 0's prep is still pending, chunk 0 dispatches first.
    prepGates[1]!.resolve()
    prepGates[2]!.resolve()
    prepGates[3]!.resolve()
    prepGates[4]!.resolve()
    const pushing = (async () => {
      for (let index = 0; index < 4; index += 1) {
        await pipeline.push('AA==', index)
      }
    })()
    await flushTurn()
    expect(dispatchedOrder).toEqual([])
    prepGates[0]!.resolve()
    await pushing
    expect(dispatchedOrder).toEqual([0, 1, 2, 3])
    expect(maxActiveReplies).toBe(4)

    // 5th chunk waits until the oldest in-flight reply settles.
    let fifthDispatched = false
    const fifth = pipeline.push('AA==', 4).then(() => {
      fifthDispatched = true
    })
    await flushTurn()
    expect(fifthDispatched).toBe(false)
    replyGates[0]!.resolve()
    await fifth
    expect(dispatchedOrder).toEqual([0, 1, 2, 3, 4])

    for (let index = 1; index < 5; index += 1) {
      replyGates[index]!.resolve()
    }
    await pipeline.flush()
  })

  it('aborts in-flight sibling chunks on the first chunk failure', async () => {
    const gates = [deferred(), deferred()]
    const signals: AbortSignal[] = []
    const pipeline = createAttachmentChunkPipeline(async (_b64, offset, onDispatched, signal) => {
      signals.push(signal)
      onDispatched()
      await gates[offset]!.promise
      if (offset === 0) {
        throw new Error('chunk 0 failed')
      }
    }, 4)

    await pipeline.push('AA==', 0)
    await pipeline.push('BB==', 1)
    expect(signals[1]?.aborted).toBe(false)

    const siblingAborted = new Promise<void>((resolve) => {
      signals[1]!.addEventListener('abort', () => resolve(), { once: true })
    })
    gates[0]!.resolve()
    await siblingAborted
    expect(signals[1]?.aborted).toBe(true)

    gates[1]!.resolve()
    await expect(pipeline.flush()).rejects.toThrow('chunk 0 failed')
  })

  it('retries uploadStart after a sibling frees a host slot, and fails immediately when no sibling holds one', async () => {
    const gate = createAttachmentBatchSlotGate()
    let freeSlots = 1
    const first = await gate.acquire(async () => {
      freeSlots -= 1
      return 'u1'
    })
    expect(first).toBe('u1')

    const secondBlocked = deferred()
    const second = gate.acquire(async () => {
      if (freeSlots === 0) {
        secondBlocked.resolve()
        throw new Error('Too many attachment uploads are in progress')
      }
      freeSlots -= 1
      return 'u2'
    })
    await secondBlocked.promise
    await flushTurn()
    freeSlots += 1
    gate.release()
    await expect(second).resolves.toBe('u2')
    freeSlots += 1
    gate.release()

    // With no sibling in this batch holding a slot, host cap errors propagate immediately.
    await expect(
      gate.acquire(async () => {
        throw new Error('Too many attachment uploads are in progress')
      })
    ).rejects.toThrow('Too many attachment uploads are in progress')
  })

  it('unblocks a competing upload on the same server when a pipelined file is refused', async () => {
    const refusal = deferred()
    const replies = deferred()
    const first = createAttachmentChunkPipeline(
      async (_, offset, dispatched) => {
        dispatched()
        if (offset === 0) {
          await refusal.promise
          throw new Error('Server refused chunk')
        }
        await replies.promise
      },
      4,
      undefined,
      'paired'
    )
    const sent: number[] = []
    const sibling = createAttachmentChunkPipeline(
      async (_, offset, dispatched) => {
        sent.push(offset)
        dispatched()
        await replies.promise
      },
      4,
      undefined,
      toRelayedWslHostEnvironmentId({ pairedEnvironmentId: 'paired', hostEnvironmentId: 'wsl' })
    )
    try {
      for (let i = 0; i < 4; i++) {
        await first.push('AA==', i)
      }
      // A stuck file cannot block the first piece, but the next one must wait.
      await sibling.push('AA==', 0)
      const queued = sibling.push('AA==', 1)
      await flushTurn()
      expect(sent).toEqual([0])
      refusal.resolve()
      await queued
      await sibling.push('AA==', 2)
      await sibling.push('AA==', 3)
      expect(sent).toEqual([0, 1, 2, 3])
      replies.resolve()
      await expect(first.flush()).rejects.toThrow('Server refused chunk')
      await sibling.flush()
    } finally {
      refusal.resolve()
      replies.resolve()
      first.cancel()
      sibling.cancel()
    }
  })
})
