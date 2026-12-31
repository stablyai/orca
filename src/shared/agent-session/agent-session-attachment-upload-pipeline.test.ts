import { describe, expect, it } from 'vitest'
import {
  createAttachmentBatchSlotGate,
  createAttachmentChunkPipeline
} from './agent-session-attachment-upload-pipeline'
import { createAttachmentUploadPacer } from './agent-session-attachment-upload-pacer'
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
})

describe('createAttachmentUploadPacer', () => {
  it('returns slots when an upload fails, is cancelled, or is refused, and resets once idle', async () => {
    let time = 0
    const open = createAttachmentUploadPacer(() => time)
    const first = open('srv-1')
    const second = open(
      toRelayedWslHostEnvironmentId({ pairedEnvironmentId: 'srv-1', hostEnvironmentId: 'wsl-1' })
    )

    // Fill the initial 4-slot shared allowance across a paired server and its relayed WSL host.
    const r1 = await first.acquire()
    const r2 = await first.acquire()
    const r3 = await second.acquire()
    const failed = first.run(async () => {
      throw new Error('refused by server')
    })
    await expect(failed).rejects.toThrow('refused by server')

    // Refused upload returned its slot, so slot 4 is immediately available again.
    const r4 = await second.acquire()

    // A 5th acquire waits and can be cancelled without leaking a waiter or slot.
    const cancel = new AbortController()
    const cancelledWait = first.acquire(cancel.signal)
    cancel.abort(new Error('cancelled'))
    await expect(cancelledWait).rejects.toThrow('cancelled')

    // Closing the first upload returns all of its active slots and unblocks a waiting sibling.
    let siblingGranted = false
    const waiting = second.acquire().then((release) => {
      siblingGranted = true
      return release
    })
    await flushTurn()
    expect(siblingGranted).toBe(false)
    first.close()
    const r5 = await waiting
    expect(siblingGranted).toBe(true)

    // Shrink limit down to 2 with slow acks, then close all uploads and confirm fresh state (4).
    time += 100
    r3(true)
    time += 1000
    r4(true)
    time += 1000
    r5(true)
    second.close()

    const fresh = open('srv-1')
    const freshReleases = await Promise.all([
      fresh.acquire(),
      fresh.acquire(),
      fresh.acquire(),
      fresh.acquire()
    ])
    expect(freshReleases).toHaveLength(4)
    r1(false)
    r2(false)
    fresh.close()
  })

  it('keeps a healthy upload progressing when a sibling file stalls holding the server allowance', async () => {
    let time = 0
    const open = createAttachmentUploadPacer(() => time)
    const stuck = open('srv-stuck')
    const healthy = open('srv-stuck')

    // Drive the server limit down to 2 with slow acks, then leave the stuck upload holding both.
    const warmup = await stuck.acquire()
    time += 100
    warmup(true)
    for (let i = 0; i < 3; i += 1) {
      const slow = await stuck.acquire()
      time += 1200
      slow(true)
    }
    const held1 = await stuck.acquire()
    const held2 = await stuck.acquire()

    // Even with both shared slots held indefinitely, the healthy file finishes multiple chunks.
    const completed: number[] = []
    for (let chunk = 0; chunk < 4; chunk += 1) {
      await healthy.run(async () => {
        time += 1000
        completed.push(chunk)
      })
    }
    expect(completed).toEqual([0, 1, 2, 3])

    // A healthy file's queued second chunk wakes as soon as its first chunk finishes.
    const firstChunk = await healthy.acquire()
    let secondWoke = false
    const secondChunk = healthy.acquire().then((release) => {
      secondWoke = true
      return release
    })
    await flushTurn()
    expect(secondWoke).toBe(false)
    time += 1000
    firstChunk(true)
    const secondRelease = await secondChunk
    expect(secondWoke).toBe(true)
    secondRelease(true)

    held1(false)
    held2(false)
    stuck.close()
    healthy.close()
  })

  it('never exceeds server chunk limits on fast links, including pipelined and non-pipelined older servers', async () => {
    let time = 0
    const open = createAttachmentUploadPacer(() => time)
    for (const windowSize of [1, 4]) {
      const serverId = `srv-old-${windowSize}`
      let activeOnServer = 0
      let maxPerFile = 0
      const offsets: number[] = []
      const pace = open(serverId)
      const pipeline = createAttachmentChunkPipeline(async (_b64, offset, onDispatched, signal) => {
        await pace.run(async () => {
          activeOnServer += 1
          maxPerFile = Math.max(maxPerFile, activeOnServer)
          offsets.push(offset)
          onDispatched()
          await flushTurn()
          time += 20
          activeOnServer -= 1
        }, signal)
      }, windowSize)
      for (let i = 0; i < 12; i += 1) {
        await pipeline.push('AA==', i)
      }
      await pipeline.flush()
      pace.close()
      expect(maxPerFile).toBe(windowSize)
      expect(offsets).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    }
  })
})
