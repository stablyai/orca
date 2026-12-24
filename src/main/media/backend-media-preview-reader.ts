import { z } from 'zod'
import { MAX_FILE_RANGE_READ_BYTES } from '../../shared/file-content/file-range-read'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { createMediaRangeResponse } from './media-range-response'

/** Main-only control RPC method serving backend-owned `orca-media://` grants by range. */
export const BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD = 'runtime-ipc.mediaPreview'

export const BackendRuntimeMediaPreviewParamsSchema = lazyZodSchema(() => {
  const id = z.string().min(1).max(256)
  const off = z.number().int().nonnegative()
  const len = off.max(MAX_FILE_RANGE_READ_BYTES)
  return z.discriminatedUnion('action', [
    z
      .object({
        action: z.literal('open'),
        token: id,
        offset: off,
        length: len,
        singleShot: z.boolean().optional()
      })
      .strip(),
    z.object({ action: z.literal('read'), responseId: id, offset: off, length: len }).strip(),
    z.object({ action: z.literal('close'), responseId: id }).strip()
  ])
})
export type BackendRuntimeMediaPreviewParams = z.infer<
  typeof BackendRuntimeMediaPreviewParamsSchema
>

export const BackendRuntimeMediaPreviewResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z
      .object({
        status: z.literal('ok'),
        mimeType: z.string().min(1).max(128),
        size: z.number().int().nonnegative(),
        responseId: z.string().min(1).max(256).optional(),
        bytes: z.custom<Uint8Array>((v): v is Uint8Array => v instanceof Uint8Array)
      })
      .strip(),
    z
      .object({
        status: z.enum(['closed', 'not-found', 'changed', 'pairing-changed', 'upstream-error'])
      })
      .strip()
  ])
)
export type BackendRuntimeMediaPreviewResult = z.infer<
  typeof BackendRuntimeMediaPreviewResultSchema
>

export type BackendMediaPreviewControlCall = (
  method: string,
  params: unknown,
  signal?: AbortSignal
) => Promise<unknown>

function initialReadPlan(request: Request) {
  if (request.method === 'HEAD') {
    return { offset: 0, length: 0, singleShot: true }
  }
  const range = request.headers.get('range')
  if (!range || /^bytes=-\d+$/.test(range)) {
    return { offset: 0, length: range ? 0 : MAX_FILE_RANGE_READ_BYTES, singleShot: false }
  }
  const match = /^bytes=(\d+)-(\d*)$/.exec(range)
  const start = match ? Number(match[1]) : -1
  const end = match?.[2] ? Number(match[2]) : undefined
  if (
    !match ||
    !Number.isSafeInteger(start) ||
    (end !== undefined && (!Number.isSafeInteger(end) || end < start))
  ) {
    return { offset: 0, length: 0, singleShot: true }
  }
  const span = end === undefined ? undefined : end - start + 1
  return {
    offset: start,
    length:
      span === undefined ? MAX_FILE_RANGE_READ_BYTES : Math.min(MAX_FILE_RANGE_READ_BYTES, span),
    singleShot: span !== undefined && span <= MAX_FILE_RANGE_READ_BYTES
  }
}

/** Serves an `orca-media://` request on Electron main by pulling ranges from the backend. */
export async function handleBackendMediaPreviewRequest(
  request: Request,
  callRuntimeControl: BackendMediaPreviewControlCall
): Promise<Response> {
  const url = new URL(request.url)
  const token = url.hostname === 'file' ? url.pathname.slice(1) : ''
  if (!token) {
    return new Response(null, { status: 404 })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405 })
  }
  const controller = new AbortController()
  const onAbort = (): void => controller.abort()
  if (request.signal.aborted) {
    onAbort()
  } else {
    request.signal.addEventListener('abort', onAbort, { once: true })
  }
  const cleanup = (): void => {
    request.signal.removeEventListener('abort', onAbort)
    controller.abort()
  }

  const plan = initialReadPlan(request)
  let first: BackendRuntimeMediaPreviewResult
  try {
    first = BackendRuntimeMediaPreviewResultSchema.parse(
      await callRuntimeControl(
        BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD,
        { action: 'open', token, ...plan },
        controller.signal
      )
    )
  } catch {
    cleanup()
    return new Response(null, { status: 502 })
  }
  if (first.status !== 'ok') {
    cleanup()
    return new Response(null, {
      status:
        first.status === 'pairing-changed' ? 410 : first.status === 'upstream-error' ? 502 : 404
    })
  }

  let responseId = first.responseId
  let prefetched =
    plan.length > 0 && first.bytes.byteLength > 0
      ? { offset: plan.offset, length: plan.length, bytes: first.bytes }
      : null

  return createMediaRangeResponse(request, first.mimeType, {
    size: first.size,
    read: async (offset, length) => {
      if (prefetched && prefetched.offset === offset && prefetched.length >= length) {
        const chunk = prefetched.bytes.subarray(0, length)
        prefetched = null
        return chunk
      }
      prefetched = null
      if (!responseId) {
        throw new Error('Media preview is no longer available')
      }
      const reply = BackendRuntimeMediaPreviewResultSchema.parse(
        await callRuntimeControl(
          BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD,
          { action: 'read', responseId, offset, length },
          controller.signal
        )
      )
      if (reply.status !== 'ok') {
        responseId = undefined
        throw new Error(
          reply.status === 'changed'
            ? 'Media file changed during playback'
            : 'Media preview is no longer available'
        )
      }
      if (offset + reply.bytes.byteLength >= first.size) {
        responseId = undefined
      }
      return reply.bytes
    },
    close: async () => {
      cleanup()
      const id = responseId
      responseId = undefined
      if (id) {
        await callRuntimeControl(
          BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD,
          { action: 'close', responseId: id },
          new AbortController().signal
        ).catch(() => {})
      }
    }
  })
}
