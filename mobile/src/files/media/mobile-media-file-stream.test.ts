import { describe, expect, it } from 'vitest'
import {
  encodeMediaFileStreamFrame,
  MEDIA_FILE_STREAM_FRAME_BYTES as CHUNK
} from '../../../../src/shared/file-content/media-file-stream'
import {
  FileReadStream,
  FileReadStreamAck
} from '../../../../src/shared/rpc-contract/filesystem/files-params'
import { deliverMediaFileStreamFrame } from '../../transport/rpc/rpc-client-media-file-stream'
import { createStreamedChunkReader, type MobileMediaStreamClient } from './mobile-media-file-stream'

const file = new Uint8Array(12 * CHUNK + 50).map((_, index) => (index >> 8) % 251)
const version = { size: file.byteLength, mtime: 3 }
const signal = new AbortController().signal

type Open = { offset: number; streamId: number; listener: (result: unknown) => void; sent: number }

/** The host sends as raw frames whatever its client has acked room for, `ahead` chunks at a time. */
function host(ahead: number) {
  const streams: Open[] = []
  const closed: number[] = []
  const single: number[] = []
  const send = (stream: Open, upTo: number): void => {
    while (stream.sent < upTo && stream.offset + stream.sent < file.byteLength) {
      const offset = stream.offset + stream.sent
      const bytes = file.subarray(offset, offset + CHUNK)
      stream.sent += bytes.byteLength
      deliverMediaFileStreamFrame(
        encodeMediaFileStreamFrame({ streamId: stream.streamId, offset, bytes }),
        streams.map((open) => ({
          method: 'files.readStream',
          params: { streamId: open.streamId },
          listener: open.listener
        }))
      )
    }
  }
  const client: MobileMediaStreamClient = {
    sendRequest: async (_method: string, params: unknown) => {
      const ack = FileReadStreamAck.parse(params)
      const stream = streams.find(({ streamId }) => streamId === ack.streamId)!
      if (ack.close) {
        closed.push(stream.offset / CHUNK)
      } else {
        queueMicrotask(() => send(stream, ack.receivedBytes + ahead * CHUNK))
      }
      return { id: 'ack', ok: true, result: { open: true }, _meta: { runtimeId: 'host' } }
    },
    subscribe: (_method: string, params: unknown, listener: (result: unknown) => void) => {
      const { offset, streamId } = FileReadStream.parse(params)
      const stream = { offset, streamId, listener, sent: 0 }
      streams.push(stream)
      queueMicrotask(() => {
        listener({ type: 'start', ...version })
        send(stream, ahead * CHUNK)
      })
      return () => {}
    }
  }
  const reader = createStreamedChunkReader({
    client,
    version,
    request: () => ({
      method: 'files.readStream',
      params: { worktree: 'id:w', relativePath: 'clip.mp4' }
    }),
    readChunk: async (offset, length) => {
      single.push(offset / CHUNK)
      return file.slice(offset, offset + length)
    }
  })
  const read = async (index: number): Promise<void> => {
    const offset = index * CHUNK
    const length = Math.min(CHUNK, file.byteLength - offset)
    const bytes = await reader.readChunk(offset, length, signal)
    expect(Buffer.from(bytes).equals(file.subarray(offset, offset + length))).toBe(true)
  }
  return { streams, closed, single, read, reader }
}

describe('createStreamedChunkReader', () => {
  it('serves sequential chunks to the end of the file from one stream', async () => {
    const run = host(2)
    for (let index = 0; index <= 12; index += 1) {
      await run.read(index)
    }
    expect(run.streams).toHaveLength(1)
    expect(run.single).toEqual([0, 1])
  })

  it('reads on when a reconnect replays the stream from its start', async () => {
    const run = host(2)
    for (const index of [0, 1, 2, 3]) {
      await run.read(index)
    }
    run.streams[0]!.listener({ type: 'start', ...version })
    for (const index of [4, 5, 6, 7]) {
      await run.read(index)
    }
    expect(run.streams.map(({ offset }) => offset / CHUNK)).toEqual([2, 6])
    expect(run.closed).toEqual([2])
  })

  it('keeps its stream through scattered reads, and moves it once playback has moved', async () => {
    const run = host(1)
    for (const index of [0, 1, 2, 11, 3, 12, 4]) {
      await run.read(index)
    }
    expect(run.streams).toHaveLength(1)
    for (const index of [8, 9, 10, 11]) {
      await run.read(index)
    }
    expect(run.streams.length).toBeLessThanOrEqual(2)
    run.reader.close()
    expect(run.closed).toHaveLength(run.streams.length)
  })
})
