import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import type { AttachmentTextRequest } from '../attachment-text/attachment-text-source'
import { readAttachmentBase64InRanges } from './agent-session-attachment-paged-read'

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

it('pipelines up to 4 range reads concurrently while reassembling exact bytes in order', async () => {
  const bytes = Buffer.from(Array.from({ length: 1_500_000 }, (_, index) => (index * 13) % 256))
  const digest = createHash('sha256').update(bytes).digest('hex')
  let active = 0
  let peak = 0
  let rangeRequests = 0
  const pending: (() => void)[] = []

  const read = async (request: AttachmentTextRequest) => {
    const slice = bytes.subarray(request.offset, request.offset + request.length)
    if (request.length === 1 && !request.expectedSnapshot) {
      return {
        snapshot: digest,
        size: bytes.length,
        contentBase64: slice.toString('base64'),
        bytesRead: slice.length,
        eof: false
      }
    }
    rangeRequests += 1
    active += 1
    peak = Math.max(peak, active)
    const isLastRange = request.offset + slice.length === bytes.length
    await new Promise<void>((resolve) => {
      pending.push(() => {
        active -= 1
        resolve()
      })
      if (isLastRange) {
        while (pending.length > 0) {
          const next = pending.shift()
          if (next) {
            queueMicrotask(next)
          }
        }
      } else if (pending.length >= 4) {
        const next = pending.shift()
        if (next) {
          queueMicrotask(next)
        }
      }
    })
    return {
      snapshot: digest,
      size: bytes.length,
      contentBase64: slice.toString('base64'),
      bytesRead: slice.length,
      eof: isLastRange
    }
  }

  const base64 = await readAttachmentBase64InRanges(read, '/store/id/large.png', 2_000_000)
  expect(rangeRequests).toBeGreaterThanOrEqual(5)
  expect(peak).toBe(4)
  expect(Buffer.from(base64!, 'base64').equals(bytes)).toBe(true)
})

it('propagates a later prefetched range rejection without emitting an unhandledRejection while an earlier range is pending', async () => {
  const bytes = Buffer.alloc(600_000, 3)
  const digest = createHash('sha256').update(bytes).digest('hex')
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason)
  }
  process.on('unhandledRejection', onUnhandled)
  let releaseFirst!: () => void
  try {
    const read = async (request: AttachmentTextRequest) => {
      if (request.length === 1 && !request.expectedSnapshot) {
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

    const run = readAttachmentBase64InRanges(read, '/store/id/fail.png', 1_000_000)
    // Let range 2 reject and turn the event loop before range 1 resolves.
    await new Promise((resolve) => setTimeout(resolve, 20))
    releaseFirst()
    await expect(run).rejects.toThrow('range 2 failed early')
    expect(unhandled).toEqual([])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})
