import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import type { AttachmentTextRequest } from '../attachment-text/attachment-text-source'
import {
  attachmentBase64Ranges,
  readAttachmentBase64InRanges
} from './agent-session-attachment-paged-read'

// The host's readTextChunk contract: one snapshot per file version, a refusal on a stale one.
function host(versions: Buffer[], enforceSnapshot = true) {
  const requests: AttachmentTextRequest[] = []
  const snapshot = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
  return {
    requests,
    read: async (request: AttachmentTextRequest) => {
      requests.push(request)
      const bytes = versions[Math.min(requests.length - 1, versions.length - 1)]!
      if (
        enforceSnapshot &&
        request.expectedSnapshot &&
        request.expectedSnapshot !== snapshot(bytes)
      ) {
        throw new Error('Attachment changed. Close it and try again.')
      }
      const chunk = bytes.subarray(request.offset, request.offset + request.length)
      return {
        snapshot: snapshot(bytes),
        size: bytes.length,
        contentBase64: chunk.toString('base64'),
        bytesRead: chunk.length,
        eof: request.offset + chunk.length === bytes.length
      }
    }
  }
}

it('joins ranges into the exact file, pinned to the first snapshot', async () => {
  const bytes = Buffer.from(Array.from({ length: 700_001 }, (_, index) => (index * 7) % 256))
  const { read, requests } = host([bytes])
  const base64 = await readAttachmentBase64InRanges(read, '/store/id/big.png', 1_000_000)
  expect(Buffer.from(base64!, 'base64').equals(bytes)).toBe(true)
  expect(requests.length).toBeGreaterThan(1)
  expect(requests[0]!.length).toBe(1)
  expect(requests[1]!.expectedSnapshot).toMatch(/^[a-f0-9]{64}$/)
  expect(
    requests.slice(1).every((request) => request.expectedSnapshot === requests[1]!.expectedSnapshot)
  ).toBe(true)
})

it('stops at the cap and refuses a file that changes mid-read', async () => {
  const bytes = Buffer.alloc(600_000, 1)
  expect(await readAttachmentBase64InRanges(host([bytes]).read, '/p.png', 599_999)).toBeNull()
  // A host that skips its own check still cannot splice two versions.
  const changed = host([bytes, Buffer.alloc(600_000, 2)], false)
  await expect(readAttachmentBase64InRanges(changed.read, '/p.png', 1_000_000)).rejects.toThrow()
})

it('reassembles out-of-order concurrent range reads in strictly ascending offset order', async () => {
  const bytes = Buffer.from(Array.from({ length: 1_600_001 }, (_, index) => (index * 13) % 256))
  const digest = createHash('sha256').update(bytes).digest('hex')
  const pending: { request: AttachmentTextRequest; resolve: (value: unknown) => void }[] = []

  const read = (request: AttachmentTextRequest): Promise<unknown> => {
    if (request.offset === 0 && request.length === 1) {
      return Promise.resolve({
        snapshot: digest,
        size: bytes.length,
        contentBase64: bytes.subarray(0, 1).toString('base64'),
        bytesRead: 1,
        eof: false
      })
    }
    return new Promise((resolve) => {
      pending.push({ request, resolve })
    })
  }

  const offsets: number[] = []
  const parts: string[] = []
  const done = (async () => {
    for await (const range of attachmentBase64Ranges(read, '/store/id/big.png', 2_000_000, {
      concurrency: 2
    })) {
      offsets.push(range.offset)
      parts.push(range.base64)
    }
  })()

  // Wait for the probe to settle and verify both concurrent range reads are in flight before resolving either.
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(pending).toHaveLength(2)

  // Complete ranges out of order (newest first) while keeping the pipeline moving.
  for (let tick = 0; tick < 50; tick += 1) {
    await Promise.resolve()
    while (pending.length > 0) {
      const item = pending.pop()!
      const chunk = bytes.subarray(item.request.offset, item.request.offset + item.request.length)
      item.resolve({
        snapshot: digest,
        size: bytes.length,
        contentBase64: chunk.toString('base64'),
        bytesRead: chunk.length,
        eof: item.request.offset + chunk.length === bytes.length
      })
    }
  }
  await done

  expect(offsets).toEqual([...offsets].sort((a, b) => a - b))
  expect(offsets.at(-1)).toBe(bytes.length)
  expect(Buffer.from(parts.join(''), 'base64').equals(bytes)).toBe(true)
})

it('propagates prefetched range failures and handles early cancellation without unhandled rejections', async () => {
  const bytes = Buffer.alloc(1_600_000, 3)
  const digest = createHash('sha256').update(bytes).digest('hex')
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason)
  }
  process.on('unhandledRejection', onUnhandled)
  try {
    // Failure on range 2 while range 1 is still pending must not emit unhandledRejection.
    let releaseFirst!: () => void
    const failingRead = async (request: AttachmentTextRequest) => {
      if (request.offset === 0 && request.length === 1) {
        return {
          snapshot: digest,
          size: bytes.length,
          contentBase64: bytes.subarray(0, 1).toString('base64'),
          bytesRead: 1,
          eof: false
        }
      }
      if (request.offset === 0) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
        const slice = bytes.subarray(0, request.length)
        return {
          snapshot: digest,
          size: bytes.length,
          contentBase64: slice.toString('base64'),
          bytesRead: slice.length,
          eof: false
        }
      }
      throw new Error('range 2 failed early')
    }

    const run = readAttachmentBase64InRanges(failingRead, '/store/id/fail.png', 2_000_000, {
      concurrency: 2
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    releaseFirst()
    await expect(run).rejects.toThrow('range 2 failed early')

    // Breaking out after the first range must not leak rejections from prefetched chunks.
    const rejectors: ((error: Error) => void)[] = []
    const cancellableRead = (request: AttachmentTextRequest): Promise<unknown> => {
      if (request.offset === 0 && request.length === 1) {
        return Promise.resolve({
          snapshot: digest,
          size: bytes.length,
          contentBase64: bytes.subarray(0, 1).toString('base64'),
          bytesRead: 1,
          eof: false
        })
      }
      if (request.offset === 0) {
        const slice = bytes.subarray(0, request.length)
        return Promise.resolve({
          snapshot: digest,
          size: bytes.length,
          contentBase64: slice.toString('base64'),
          bytesRead: slice.length,
          eof: false
        })
      }
      return new Promise((_resolve, reject) => {
        rejectors.push(reject)
      })
    }

    for await (const _range of attachmentBase64Ranges(
      cancellableRead,
      '/store/id/stop.png',
      2_000_000,
      { concurrency: 2 }
    )) {
      break
    }
    expect(rejectors).toHaveLength(1)
    rejectors.forEach((reject) => reject(new Error('aborted')))
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(unhandled).toEqual([])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

// Ranges answer only when the test releases them, so it can count how many are in flight.
function heldHost(bytes: Buffer) {
  const digest = createHash('sha256').update(bytes).digest('hex')
  const reply = (request: AttachmentTextRequest) => {
    const chunk = bytes.subarray(request.offset, request.offset + request.length)
    return {
      snapshot: digest,
      size: bytes.length,
      contentBase64: chunk.toString('base64'),
      bytesRead: chunk.length,
      eof: request.offset + chunk.length === bytes.length
    }
  }
  const inFlight: (() => void)[] = []
  return {
    inFlight,
    read: (request: AttachmentTextRequest): Promise<unknown> =>
      request.length === 1
        ? Promise.resolve({ ...reply(request), eof: false })
        : new Promise((resolve) => {
            inFlight.push(() => resolve(reply(request)))
          })
  }
}

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

it('reads one range at a time until a range is fast, and again after a slow one', async () => {
  const bytes = Buffer.from(Array.from({ length: 1_500_000 }, (_, index) => (index * 7) % 256))
  const { read, inFlight } = heldHost(bytes)
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  try {
    const parts: string[] = []
    const done = (async () => {
      for await (const range of attachmentBase64Ranges(read, '/store/id/clip.mp4', 2_000_000, {
        concurrency: 2,
        slowRangeMs: 4_000
      })) {
        parts.push(range.base64)
      }
    })()
    const inFlightAfter = async (elapsedMs: number): Promise<number> => {
      now += elapsedMs
      inFlight.shift()!()
      await settled()
      return inFlight.length
    }
    await settled()
    expect(inFlight).toHaveLength(1)
    expect(await inFlightAfter(1_000)).toBe(2)
    expect(await inFlightAfter(1_000)).toBe(2)
    expect(await inFlightAfter(5_000)).toBe(1)
    // 6 s after its launch, but only 1 s after the range it queued behind: fast.
    expect(await inFlightAfter(1_000)).toBe(2)
    while (inFlight.length > 0) {
      inFlight.shift()!()
      await settled()
    }
    await done
    expect(Buffer.from(parts.join(''), 'base64').equals(bytes)).toBe(true)
  } finally {
    clock.mockRestore()
  }
})

it.each([0, -1, Number.NaN])('never widens with a slowRangeMs of %s', async (slowRangeMs) => {
  const { read, inFlight } = heldHost(Buffer.alloc(900_000, 5))
  const done = (async () => {
    for await (const _range of attachmentBase64Ranges(read, '/store/id/clip.mp4', 2_000_000, {
      concurrency: 2,
      slowRangeMs
    })) {
      // drained
    }
  })()
  await settled()
  while (inFlight.length > 0) {
    expect(inFlight).toHaveLength(1)
    inFlight.shift()!()
    await settled()
  }
  await done
})
