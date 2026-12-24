import { z } from 'zod'
import { MAX_FILE_RANGE_READ_BYTES } from '../../shared/file-content/file-range-read'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { createMediaRangeResponse } from './media-range-response'

/** Main-only control RPC method serving backend-owned `orca-media://` grants by range. */
export const BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD = 'runtime-ipc.mediaPreview'

export const BackendRuntimeMediaPreviewParamsSchema = lazyZodSchema(() =>
  z
    .object({
      token: z.string().min(1).max(256),
      offset: z.number().int().nonnegative(),
      length: z.number().int().nonnegative().max(MAX_FILE_RANGE_READ_BYTES),
      expectedVersion: z.string().min(1).max(256).optional()
    })
    .strip()
)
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
        version: z.string().min(1).max(256),
        bytes: z.custom<Uint8Array>((value): value is Uint8Array => value instanceof Uint8Array)
      })
      .strip(),
    z
      .object({
        status: z.enum(['not-found', 'changed', 'pairing-changed', 'upstream-error'])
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

function initialReadPlan(request: Request): { offset: number; length: number } {
  if (request.method === 'HEAD') {
    return { offset: 0, length: 0 }
  }
  const range = request.headers.get('range')
  if (!range) {
    return { offset: 0, length: MAX_FILE_RANGE_READ_BYTES }
  }
  const match = /^bytes=(\d+)-(\d*)$/.exec(range)
  if (!match) {
    return { offset: 0, length: 0 }
  }
  const start = Number(match[1])
  const end = match[2] ? Number(match[2]) : undefined
  if (
    !Number.isSafeInteger(start) ||
    (end !== undefined && (!Number.isSafeInteger(end) || end < start))
  ) {
    return { offset: 0, length: 0 }
  }
  const length =
    end === undefined
      ? MAX_FILE_RANGE_READ_BYTES
      : Math.min(MAX_FILE_RANGE_READ_BYTES, end - start + 1)
  return { offset: start, length }
}

/** Serves an `orca-media://` request on Electron main by pulling version-checked ranges from the backend. */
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
  const forwardAbort = (): void => controller.abort()
  if (request.signal.aborted) {
    forwardAbort()
  } else {
    request.signal.addEventListener('abort', forwardAbort, { once: true })
  }
  const cleanup = (): void => {
    request.signal.removeEventListener('abort', forwardAbort)
    controller.abort()
  }

  const plan = initialReadPlan(request)
  let first: BackendRuntimeMediaPreviewResult
  try {
    const raw = await callRuntimeControl(
      BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD,
      { token, offset: plan.offset, length: plan.length },
      controller.signal
    )
    first = BackendRuntimeMediaPreviewResultSchema.parse(raw)
  } catch {
    cleanup()
    return new Response(null, { status: 502 })
  }
  if (first.status !== 'ok') {
    cleanup()
    if (first.status === 'pairing-changed') {
      return new Response(null, { status: 410 })
    }
    if (first.status === 'upstream-error') {
      return new Response(null, { status: 502 })
    }
    return new Response(null, { status: 404 })
  }

  let prefetched: { offset: number; length: number; bytes: Uint8Array } | null =
    plan.length > 0 && first.bytes.byteLength > 0
      ? { offset: plan.offset, length: plan.length, bytes: first.bytes }
      : null
  const { version } = first

  return createMediaRangeResponse(request, first.mimeType, {
    size: first.size,
    read: async (offset, length) => {
      if (prefetched && prefetched.offset === offset && prefetched.length >= length) {
        const chunk = prefetched.bytes.subarray(0, length)
        prefetched = null
        return chunk
      }
      prefetched = null
      const raw = await callRuntimeControl(
        BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD,
        { token, offset, length, expectedVersion: version },
        controller.signal
      )
      const reply = BackendRuntimeMediaPreviewResultSchema.parse(raw)
      if (reply.status !== 'ok') {
        throw new Error(
          reply.status === 'changed'
            ? 'Media file changed during playback'
            : 'Media preview is no longer available'
        )
      }
      return reply.bytes
    },
    close: async () => cleanup()
  })
}
