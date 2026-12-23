import { describe, expect, it } from 'vitest'
import {
  createAttachmentBatchSlotGate,
  createAttachmentChunkPipeline
} from './agent-session-attachment-upload-pipeline'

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

  it('wakes remaining waiters so a failed retry after release never strands queued siblings', async () => {
    const gate = createAttachmentBatchSlotGate()
    let freeSlots = 1
    await gate.acquire(async () => {
      freeSlots -= 1
      return 'a'
    })

    const bBlocked = deferred()
    const cBlocked = deferred()
    let bAttempts = 0
    const b = gate.acquire(async () => {
      bAttempts += 1
      if (bAttempts === 1) {
        bBlocked.resolve()
        throw new Error('Too many attachment uploads are in progress')
      }
      throw new Error('uploadStart failed for B')
    })
    const c = gate.acquire(async () => {
      if (freeSlots === 0) {
        cBlocked.resolve()
        throw new Error('Too many attachment uploads are in progress')
      }
      freeSlots -= 1
      return 'c'
    })

    await Promise.all([bBlocked.promise, cBlocked.promise])
    await flushTurn()
    freeSlots += 1
    gate.release()

    await expect(b).rejects.toThrow('uploadStart failed for B')
    await expect(c).resolves.toBe('c')
    freeSlots += 1
    gate.release()
  })
})
