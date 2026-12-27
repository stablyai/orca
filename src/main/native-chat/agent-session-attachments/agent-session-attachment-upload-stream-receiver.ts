import {
  ATTACHMENT_STREAM_FRAME_BYTES,
  ATTACHMENT_STREAM_STALL_MS,
  ATTACHMENT_STREAM_WINDOW_BYTES,
  type AttachmentUploadStreamEvent
} from '../../../shared/agent-session/agent-session-attachment-upload-stream'
import { abortSignalReason } from '../../../shared/concurrency/abort-signal-reason'
import type { AgentSessionAttachmentStore } from './agent-session-attachment-store'

export async function receiveAttachmentUploadStream(
  store: AgentSessionAttachmentStore,
  upload: { callerKey: string; uploadId: string },
  transport: {
    emit: (event: AttachmentUploadStreamEvent) => void
    registerBinaryMessageHandler: (
      handler: (bytes: Uint8Array<ArrayBufferLike>) => void
    ) => () => void
    signal?: AbortSignal
  }
): Promise<void> {
  const { emit, signal } = transport
  const size = store.uploadStreamLength(upload)
  const done = Promise.withResolvers<{ error: unknown } | undefined>()
  let received = 0
  let written = 0
  let settled = false
  const fail = (error: unknown): void => {
    if (!settled) {
      settled = true
      done.resolve({ error })
    }
  }
  const stall = setTimeout(
    () => fail(new Error('The desktop stopped sending the attachment.')),
    ATTACHMENT_STREAM_STALL_MS
  ).unref()
  const onAbort = (): void => fail(abortSignalReason(signal!))
  let unregister: (() => void) | undefined
  try {
    signal?.throwIfAborted()
    unregister = transport.registerBinaryMessageHandler((bytes) => {
      if (settled) {
        return
      }
      const next = received + bytes.byteLength
      if (
        bytes.byteLength === 0 ||
        bytes.byteLength !== Math.min(ATTACHMENT_STREAM_FRAME_BYTES, size - received) ||
        next - written > ATTACHMENT_STREAM_WINDOW_BYTES
      ) {
        fail(new Error('The desktop sent an unexpected part of the attachment.'))
        return
      }
      const offset = received
      received = next
      void store
        .appendBytes(upload, offset, bytes)
        .then(({ receivedBytes }) => {
          if (settled) {
            return
          }
          written = receivedBytes
          stall.refresh()
          emit({ type: 'progress', written })
          if (written === size) {
            settled = true
            done.resolve(undefined)
          }
        })
        .catch(fail)
    })
    signal?.addEventListener('abort', onAbort, { once: true })
    emit({ type: 'start' })
    const failure = size === 0 ? undefined : await done.promise
    if (failure) {
      throw failure.error
    }
    signal?.throwIfAborted()
    settled = true
    emit({ type: 'end' })
  } catch (error) {
    settled = true
    await store.abortUpload(upload)
    throw error
  } finally {
    clearTimeout(stall)
    signal?.removeEventListener('abort', onAbort)
    unregister?.()
  }
}
