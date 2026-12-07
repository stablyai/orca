import { describe, expect, it } from 'vitest'
import { RuntimeRpcCallQueuePool } from '../remote-runtime/rpc/runtime-rpc-call-queue'
import {
  attachmentUploadAppendTimeoutMs,
  createAttachmentBatchSlotGate,
  createAttachmentChunkPipeline,
  runWithConcurrency
} from './agent-session-attachment-upload-pipeline'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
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
    await Promise.resolve()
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
    await Promise.resolve()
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

    gates[0]!.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(signals[1]?.aborted).toBe(true)

    gates[1]!.resolve()
    await expect(pipeline.flush()).rejects.toThrow('chunk 0 failed')
  })

  it('isolates uploadAppend in a 4-slot bulk-write lane without blocking foreground RPCs and scales append timeout', async () => {
    const pool = new RuntimeRpcCallQueuePool()
    const gates = Array.from({ length: 6 }, deferred)
    let activeAppends = 0
    let maxActiveAppends = 0
    const appends = gates.map((gate) =>
      pool.enqueue('env-1', 'agentSessionAttachment.uploadAppend', async () => {
        activeAppends += 1
        maxActiveAppends = Math.max(maxActiveAppends, activeAppends)
        await gate.promise
        activeAppends -= 1
      })
    )
    await Promise.resolve()
    expect(maxActiveAppends).toBe(4)

    // Foreground RPCs still run immediately while bulk-write is saturated.
    await expect(pool.enqueue('env-1', 'session.tabs.list', async () => 'ok')).resolves.toBe('ok')

    for (const gate of gates) {
      gate.resolve()
    }
    await Promise.all(appends)
    expect(attachmentUploadAppendTimeoutMs(30_000, 4)).toBe(120_000)
    expect(attachmentUploadAppendTimeoutMs(30_000, 1)).toBe(30_000)
  })

  it('retries uploadStart after a sibling frees a host slot, and fails immediately when no sibling holds one', async () => {
    const gate = createAttachmentBatchSlotGate()
    let freeSlots = 1
    const first = await gate.acquire(async () => {
      freeSlots -= 1
      return 'u1'
    })
    expect(first).toBe('u1')

    const second = gate.acquire(async () => {
      if (freeSlots === 0) {
        throw new Error('Too many attachment uploads are in progress')
      }
      freeSlots -= 1
      return 'u2'
    })
    await Promise.resolve()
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

  it('bounds concurrent file execution while preserving input order', async () => {
    const gates = Array.from({ length: 5 }, deferred)
    let active = 0
    let maxActive = 0
    const running = runWithConcurrency([0, 1, 2, 3, 4], 3, async (item) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await gates[item]!.promise
      active -= 1
      return item * 10
    })
    await Promise.resolve()
    expect(maxActive).toBe(3)
    // Finish items out of order (2 -> 1 -> 0 -> 4 -> 3) and assert results preserve input order.
    gates[2]!.resolve()
    gates[1]!.resolve()
    gates[0]!.resolve()
    await Promise.resolve()
    gates[4]!.resolve()
    gates[3]!.resolve()
    expect(await running).toEqual([0, 10, 20, 30, 40])
    expect(maxActive).toBe(3)
  })
})
