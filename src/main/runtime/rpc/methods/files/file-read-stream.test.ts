import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  decodeMediaFileStreamFrame,
  MEDIA_FILE_STREAM_FRAME_BYTES as FRAME,
  type MediaFileStreamEvent
} from '../../../../../shared/file-content/media-file-stream'
import { ackFileReadStream, streamFileRead } from './file-read-stream'
import { MediaStreamWindow } from './media-stream-window'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const size = 6 * FRAME + 10
const content = Buffer.alloc(size, 0).map((_, index) => index % 251)

function start(
  options: { deviceId?: string; binaryFrames?: boolean; versioned?: 'live' | 'before-read' } = {}
) {
  const abort = new AbortController()
  const frames: { offset: number; bytes: Uint8Array }[] = []
  const events: MediaFileStreamEvent[] = []
  const file = { mtime: 1 }
  const context = {
    pairedDeviceId: options.deviceId ?? 'device',
    signal: abort.signal,
    sendBinary: (encoded: Uint8Array) => {
      frames.push(decodeMediaFileStreamFrame(encoded)!)
    }
  }
  const done = streamFileRead(
    context,
    { offset: 10, length: 100 * FRAME, streamId: 9, binaryFrames: options.binaryFrames ?? true },
    {
      stat: async () => ({ size, isDirectory: false, mtime: file.mtime }),
      readChunk: async (offset, length) => {
        const bytes = content.subarray(offset, offset + length)
        return {
          contentBase64: Buffer.from(bytes).toString('base64'),
          bytesRead: bytes.byteLength,
          eof: offset + length >= size,
          ...(options.versioned
            ? { size, mtime: options.versioned === 'live' ? file.mtime : 1 }
            : {})
        }
      }
    },
    (event) => events.push(event)
  )
  const settled = done.then(
    () => 'ended',
    (error: Error) => error.message
  )
  const ack = (receivedBytes: number, close?: boolean) =>
    ackFileReadStream(context, { streamId: 9, receivedBytes, close })
  return { abort, file, frames, events, settled, ack }
}

describe('streamFileRead', () => {
  it('sends only a window ahead of the acks, then the exact bytes to the end of the file', async () => {
    const run = start()
    await vi.advanceTimersByTimeAsync(50)
    expect(run.frames).toHaveLength(2)
    run.ack(FRAME)
    await vi.advanceTimersByTimeAsync(0)
    expect(run.frames.length).toBeGreaterThan(2)
    for (let sent = 2; sent <= 6; sent += 1) {
      run.ack(sent * FRAME)
      await vi.advanceTimersByTimeAsync(10)
    }
    expect(await run.settled).toBe('ended')
    expect(run.events.map(({ type }) => type)).toEqual(['start', 'end'])
    const received = Buffer.concat(run.frames.map(({ bytes }) => bytes))
    expect(received.equals(content.subarray(10))).toBe(true)
    expect(run.ack(0).open).toBe(false)
  })

  it("ignores another device's ack and an older ack that lands last", async () => {
    const run = start()
    await vi.advanceTimersByTimeAsync(1000)
    const other = { pairedDeviceId: 'other' }
    expect(ackFileReadStream(other, { streamId: 9, receivedBytes: 2 * FRAME }).open).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(run.frames).toHaveLength(2)
    run.ack(2 * FRAME)
    run.ack(FRAME)
    await vi.advanceTimersByTimeAsync(0)
    // Two acked plus a three-frame window; a rewound ack would leave room for one fewer.
    expect(run.frames).toHaveLength(5)
    run.ack(0, true)
    expect(await run.settled).toBe('ended')
  })

  it.each(['live', 'before-read', undefined] as const)(
    'fails a short stream whose file is rewritten at the same size (chunk version: %s)',
    async (versioned) => {
      const run = start({ versioned })
      await vi.advanceTimersByTimeAsync(0)
      run.file.mtime = 2
      for (let sent = 1; sent <= 6; sent += 1) {
        run.ack(sent * FRAME)
        await vi.advanceTimersByTimeAsync(10)
      }
      expect(await run.settled).toBe('The file changed on its host while it was being read.')
      expect(run.events.map(({ type }) => type)).toEqual(['start'])
    }
  )

  it('stops for a closed connection and for a reader gone quiet', async () => {
    const closed = start()
    await vi.advanceTimersByTimeAsync(0)
    closed.abort.abort()
    expect(await closed.settled).toBe('ended')
    const quiet = start()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await quiet.settled).toBe('The client stopped reading the file.')
    expect(quiet.ack(FRAME).open).toBe(false)
  })
})

describe('MediaStreamWindow', () => {
  const run = (bytesPerMs: number, roundTripMs: number): number => {
    const window = new MediaStreamWindow(16 * FRAME, 0)
    const arrivals: { at: number; end: number }[] = []
    let sent = 0
    let linkFree = 0
    for (let now = 0; now < 20_000; now += 1) {
      while (arrivals[0] && arrivals[0].at <= now) {
        window.ack(arrivals.shift()!.end, now)
      }
      while (window.hasRoom(sent, FRAME)) {
        sent += FRAME
        window.sent(sent, now)
        linkFree = Math.max(now, linkFree) + FRAME / bytesPerMs
        arrivals.push({ at: linkFree + roundTripMs, end: sent })
      }
    }
    return (sent - window.ackedBytes) / FRAME
  }

  it('opens fully on a fast distant link and stays small on a slow one', () => {
    expect(run(25_000, 200)).toBe(16)
    expect(run(25_000, 800)).toBe(16)
    expect(run(625, 50)).toBeLessThanOrEqual(3)
  })
})
