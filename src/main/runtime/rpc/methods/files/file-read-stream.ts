import {
  encodeMediaFileStreamFrame,
  MEDIA_FILE_STREAM_FRAME_BYTES,
  MEDIA_FILE_STREAM_PHONE_WINDOW_BYTES,
  MEDIA_FILE_STREAM_WINDOW_BYTES,
  sameMediaFileVersion,
  type MediaFileStreamEvent,
  type MediaFileStreamVersion
} from '../../../../../shared/file-content/media-file-stream'
import type { RuntimeFileReadChunkResult } from '../../../../../shared/file-content/runtime-file-read'
import type { RpcContext } from '../../core'
import { MediaStreamWindow } from './media-stream-window'

// A paused player stops acking; it opens another stream when it plays on.
const ACK_IDLE_MS = 60_000
const RESTAT_EVERY_FRAMES = 16
const MAX_STREAMS_PER_DEVICE = 16

type StreamCaller = Pick<RpcContext, 'pairedDeviceId' | 'signal' | 'clientKind' | 'sendBinary'>
type OpenStream = { ack: (receivedBytes: number) => void; close: () => void }
const openStreams = new Map<string, Map<number, OpenStream>>()

const deviceKey = (context: StreamCaller): string => context.pairedDeviceId ?? ''

/** False once the stream has ended, so its client opens another. */
export function ackFileReadStream(
  context: StreamCaller,
  params: { streamId: number; receivedBytes: number; close?: boolean }
): { open: boolean } {
  const stream = openStreams.get(deviceKey(context))?.get(params.streamId)
  if (!stream) {
    return { open: false }
  }
  if (params.close) {
    stream.close()
    return { open: false }
  }
  stream.ack(params.receivedBytes)
  return { open: true }
}

/** Sends a range through the file's own chunk read, so every chunk passes the checks a single read does. */
export async function streamFileRead(
  context: StreamCaller,
  params: { offset: number; length: number; streamId: number; binaryFrames?: boolean },
  file: {
    stat: () => Promise<MediaFileStreamVersion & { isDirectory: boolean }>
    readChunk: (offset: number, length: number) => Promise<RuntimeFileReadChunkResult>
  },
  emit: (event: MediaFileStreamEvent) => void
): Promise<void> {
  const { streamId } = params
  const key = deviceKey(context)
  const streams = openStreams.get(key) ?? new Map<number, OpenStream>()
  if (streams.has(streamId) || streams.size >= MAX_STREAMS_PER_DEVICE) {
    throw new Error('Too many files are streaming to this device.')
  }
  const window = new MediaStreamWindow(
    context.clientKind === 'mobile'
      ? MEDIA_FILE_STREAM_PHONE_WINDOW_BYTES
      : MEDIA_FILE_STREAM_WINDOW_BYTES,
    Date.now()
  )
  let sent = 0
  let closed = false
  let wake: (() => void) | null = null
  const notify = (): void => {
    wake?.()
    wake = null
  }
  const stream: OpenStream = {
    ack: (receivedBytes) => {
      // Acks are separate calls, so an older one can land last.
      if (receivedBytes > window.ackedBytes) {
        window.ack(Math.min(receivedBytes, sent), Date.now())
        notify()
      }
    },
    close: () => {
      closed = true
      notify()
    }
  }
  streams.set(streamId, stream)
  openStreams.set(key, streams)
  context.signal?.addEventListener('abort', notify)
  const stopped = (): boolean => closed || context.signal?.aborted === true
  const waitForRoom = async (bytes: number): Promise<void> => {
    while (!stopped() && !window.hasRoom(sent, bytes)) {
      const acked = window.ackedBytes
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ACK_IDLE_MS)
        timer.unref()
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      if (!stopped() && window.ackedBytes === acked) {
        throw new Error('The client stopped reading the file.')
      }
    }
  }
  try {
    const { isDirectory, ...version } = await file.stat()
    if (isDirectory) {
      throw new Error('Cannot read a directory')
    }
    emit({ type: 'start', ...version })
    const length = Math.min(params.length, Math.max(0, version.size - params.offset))
    for (let index = 1; sent < length; index += 1) {
      const bytes = Math.min(MEDIA_FILE_STREAM_FRAME_BYTES, length - sent)
      await waitForRoom(bytes)
      if (stopped()) {
        return
      }
      const offset = params.offset + sent
      const chunk = await file.readChunk(offset, bytes)
      const { size, mtime, ctime } = chunk
      // A chunk without its file's version is checked by a stat before the stream ends.
      const restat =
        index % RESTAT_EVERY_FRAMES === 0 || (mtime === undefined && sent + bytes === length)
      if (
        chunk.bytesRead !== bytes ||
        (size !== undefined &&
          mtime !== undefined &&
          !sameMediaFileVersion({ size, mtime, ctime }, version)) ||
        (restat && !sameMediaFileVersion(await file.stat(), version))
      ) {
        throw new Error('The file changed on its host while it was being read.')
      }
      if (stopped()) {
        return
      }
      sent += bytes
      window.sent(sent, Date.now())
      if (!params.binaryFrames) {
        emit({ type: 'data', offset, contentBase64: chunk.contentBase64 })
      } else if (
        context.sendBinary?.(
          encodeMediaFileStreamFrame({
            streamId,
            offset,
            bytes: Buffer.from(chunk.contentBase64, 'base64')
          })
        ) === false
      ) {
        return
      }
    }
    emit({ type: 'end' })
  } finally {
    context.signal?.removeEventListener('abort', notify)
    streams.delete(streamId)
    if (streams.size === 0) {
      openStreams.delete(key)
    }
  }
}
