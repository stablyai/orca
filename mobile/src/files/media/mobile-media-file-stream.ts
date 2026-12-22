// Feeds a playing file's chunk reads from one host stream, with single reads for anything it doesn't cover.

import {
  MEDIA_FILE_STREAM_ACK_METHOD,
  MEDIA_FILE_STREAM_FRAME_BYTES,
  MEDIA_FILE_STREAM_PHONE_WINDOW_BYTES,
  newMediaFileStreamId,
  readMediaFileStreamEvent,
  type MediaFileStreamVersion
} from '../../../../src/shared/file-content/media-file-stream'
import { MediaFileStreamReceiver } from '../../../../src/shared/file-content/media-file-stream-receiver'
import * as z from 'zod'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { decodeChunkBase64 } from './mobile-file-media-download'

// Reads the current stream didn't serve before another place in the file takes it over.
const TAKEOVER_MISSES = 3
const MAX_FAILED_OPENS = 2

const streamAck = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.media-stream-ack',
    method: MEDIA_FILE_STREAM_ACK_METHOD,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('media-stream-ack', z.looseObject({ open: z.boolean() }))
  })
)

export type MobileMediaStreamClient = Pick<RpcClient, 'sendRequest' | 'subscribe'>

/** A preview's client, which streams when it can subscribe. */
export type MobileMediaPlaybackClient = MobileFilePreviewRpcSender &
  Partial<MobileMediaStreamClient>

/** Clients that follow the preview to its current connection; no stream for one that cannot subscribe. */
export function playbackClients(current: () => MobileMediaPlaybackClient): {
  reads: MobileFilePreviewRpcSender
  stream: MobileMediaStreamClient | undefined
} {
  const reads: MobileFilePreviewRpcSender = {
    sendRequest: (...args) => current().sendRequest(...args)
  }
  if (!current().subscribe) {
    return { reads, stream: undefined }
  }
  const stream: MobileMediaStreamClient = {
    sendRequest: (...args) => current().sendRequest(...args),
    subscribe: (...args) => {
      const client = current()
      if (!client.subscribe) {
        throw new Error('Media stream aborted.')
      }
      return client.subscribe(...args)
    }
  }
  return { reads, stream }
}

type ReadChunk = (offset: number, length: number, signal: AbortSignal) => Promise<Uint8Array>

export function createStreamedChunkReader(args: {
  client: MobileMediaStreamClient
  version: MediaFileStreamVersion
  /** Read per open, since a granted file's grant can be renewed. */
  request: () => { method: string; params: Record<string, string> }
  readChunk: ReadChunk
}): { readChunk: ReadChunk; close: () => void } {
  const { client, version } = args
  let stream: { receiver: MediaFileStreamReceiver; close: () => void } | null = null
  let misses = 0
  let nextSequential = -1
  let failedOpens = 0
  let closed = false

  const open = (offset: number): void => {
    stream?.close()
    const streamId = newMediaFileStreamId()
    const { method, params } = args.request()
    const length = version.size - offset
    let unsubscribe: (() => void) | null = null
    const acknowledge = async (receivedBytes: number, close?: true): Promise<void> => {
      streamAck.interpret(
        await streamAck.request(
          client,
          { streamId, receivedBytes, ...(close ? { close } : {}) },
          { failWhenDisconnected: true, timeoutMs: 15_000 }
        )
      )
    }
    const receiver: MediaFileStreamReceiver = new MediaFileStreamReceiver({
      offset,
      length,
      bufferBytes: MEDIA_FILE_STREAM_PHONE_WINDOW_BYTES,
      version,
      ack: (receivedBytes) => acknowledge(receivedBytes),
      decodeBase64: decodeChunkBase64,
      onFailed: () => {
        failedOpens = receiver.delivered ? 0 : failedOpens + 1
        if (stream?.receiver === receiver) {
          stream = null
        }
        unsubscribe?.()
        unsubscribe = null
        // Dropping the subscription alone leaves the host holding the file until it times out.
        acknowledge(0, true).catch(() => {})
      }
    })
    const opened = {
      receiver,
      close: () => {
        if (!receiver.failed) {
          const delivered = receiver.delivered
          receiver.fail(new Error('Media stream aborted.'))
          // Leaving a stream before its first bytes says nothing about the host.
          failedOpens -= delivered ? 0 : 1
        }
      }
    }
    stream = opened
    const release = client.subscribe(method, { ...params, offset, length, streamId }, (result) => {
      const message =
        typeof result === 'object' &&
        result !== null &&
        'type' in result &&
        result.type === 'error' &&
        'message' in result
          ? String(result.message)
          : null
      if (message === null) {
        receiver.event(readMediaFileStreamEvent(result))
      } else {
        receiver.fail(new Error(message))
      }
    })
    if (receiver.failed) {
      release()
    } else {
      unsubscribe = release
    }
  }

  const openNear = (offset: number): void => {
    const sequential = offset === nextSequential
    nextSequential = offset + MEDIA_FILE_STREAM_FRAME_BYTES
    misses += 1
    if (
      closed ||
      !sequential ||
      failedOpens >= MAX_FAILED_OPENS ||
      nextSequential >= version.size ||
      (stream && misses < TAKEOVER_MISSES)
    ) {
      return
    }
    misses = 0
    try {
      open(nextSequential)
    } catch {
      // The client has no room for another subscription; single reads still work.
      stream = null
      failedOpens += 1
    }
  }

  return {
    readChunk: async (offset, length, signal) => {
      const receiver = stream?.receiver
      if (receiver?.covers(offset)) {
        misses = 0
        try {
          const bytes = await raceAbort(receiver.take(offset), signal)
          if (bytes.byteLength === length) {
            return bytes
          }
        } catch {
          signal.throwIfAborted()
        }
      } else {
        openNear(offset)
      }
      return args.readChunk(offset, length, signal)
    },
    close: () => {
      closed = true
      stream?.close()
    }
  }
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(new Error('Media stream aborted.'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}
