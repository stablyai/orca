import { describe, expect, it, vi } from 'vitest'
import { RemoteMediaReadAhead } from './remote-media-read-ahead'

const CHUNK = 256 * 1024
const file = Buffer.alloc(12 * CHUNK + 77).map((_, index) => (index >> 8) % 251)

/** Each stream serves `frames[n]` odd-sized frames, then fails. */
function source(frames: number[]) {
  const opened: number[] = []
  let chunksInFlight = 0
  let mostChunksInFlight = 0
  const close = vi.fn()
  const readAhead = new RemoteMediaReadAhead({
    readChunk: async (offset, length) => {
      chunksInFlight += 1
      mostChunksInFlight = Math.max(mostChunksInFlight, chunksInFlight)
      await Promise.resolve()
      chunksInFlight -= 1
      return file.subarray(offset, offset + length)
    },
    openStream: async (offset, length) => {
      let left = frames[opened.length] ?? 0
      const served = left
      let next = offset
      opened.push(offset)
      return {
        next: async () => {
          if (left === 0) {
            throw new Error('The host closed the stream.')
          }
          left -= 1
          const bytes = file.subarray(next, Math.min(next + CHUNK - 1, offset + length))
          next += bytes.byteLength
          return bytes
        },
        delivered: () => left < served,
        close
      }
    }
  })
  const readAll = async (start: number, end: number): Promise<Buffer> => {
    const parts: Uint8Array[] = []
    for (let offset = start; offset < end;) {
      const bytes = await readAhead.read(offset, Math.min(CHUNK, end - offset), end)
      parts.push(bytes)
      offset += bytes.byteLength
    }
    return Buffer.concat(parts)
  }
  return { readAll, readAhead, opened, close, most: () => mostChunksInFlight }
}

describe('RemoteMediaReadAhead', () => {
  it.each([
    ['one stream', [100], 1],
    ['a stream that drops twice', [2, 1, 100], 3],
    ['a host that cannot stream', [0], 1]
  ])('returns the exact range over %s', async (_name, frames, streams) => {
    const run = source(frames)
    const bytes = await run.readAll(1_000, file.byteLength)
    expect(bytes.equals(file.subarray(1_000))).toBe(true)
    expect(run.opened).toHaveLength(streams)
    expect(run.most()).toBe(2)
  })

  it('opens no stream for a short range, and stops at its end', async () => {
    const run = source([100])
    const bytes = await run.readAll(5, CHUNK + 5)
    expect(bytes.equals(file.subarray(5, CHUNK + 5))).toBe(true)
    expect(run.opened).toEqual([])
  })

  it('closes the stream with the response', async () => {
    const run = source([100])
    await run.readAhead.read(0, CHUNK, file.byteLength)
    run.readAhead.close()
    await vi.waitFor(() => expect(run.close).toHaveBeenCalledOnce())
    await expect(run.readAhead.read(CHUNK, CHUNK, file.byteLength)).rejects.toThrow('cancelled')
  })
})
