import type { IncomingMessage } from 'node:http'

import { classifyTruncatedHookRequest } from './transport/agent-hook-transport-interference'
import { assertJsonTextStructureWithinLimits } from '../json-stream/json-text-structure-limit'

// Tool responses can exceed 1 MB (#15791); form bodies, plus the second parse for tool-event plugins, must fit in one main-thread frame.
export const HOOK_REQUEST_MAX_BYTES = 1.25 * 1024 * 1024
const HOOK_REQUEST_INITIAL_BUFFER_BYTES = 4 * 1024

export class HookRequestPayloadTooLargeError extends Error {
  constructor(readonly maxBytes: number = HOOK_REQUEST_MAX_BYTES) {
    super(`payload too large (limit ${maxBytes} bytes)`)
    this.name = 'HookRequestPayloadTooLargeError'
  }
}

export function isHookRequestPayloadTooLargeError(
  error: unknown
): error is HookRequestPayloadTooLargeError {
  return error instanceof HookRequestPayloadTooLargeError
}

const AGENT_HOOK_JSON_STRUCTURE_LIMITS = {
  structuralTokens: 128 * 1024,
  nestingDepth: 64
} as const

export function parseAgentHookJson(content: string): unknown {
  // Cursor on Windows can pipe duplicated BOMs before the JSON (#21421).
  let offset = 0
  while (offset < content.length && content.charCodeAt(offset) === 0xfeff) {
    offset += 1
  }
  const normalizedContent = offset > 0 ? content.slice(offset) : content
  assertJsonTextStructureWithinLimits(normalizedContent, AGENT_HOOK_JSON_STRUCTURE_LIMITS)
  return JSON.parse(normalizedContent) as unknown
}

export function parseFormEncodedBody(body: string): Record<string, string> {
  const params = new URLSearchParams(body)
  const parsed: Record<string, string> = {}
  for (const [key, value] of params.entries()) {
    parsed[key] = value
  }
  return parsed
}

function parsePositiveContentLength(header: string | string[] | undefined): number {
  const raw = Array.isArray(header) ? header[0] : header
  if (!raw || !/^\d+$/.test(raw)) {
    return 0
  }
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= HOOK_REQUEST_MAX_BYTES ? parsed : 0
}

export function readRequestBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let singleChunk: Buffer | null = null
    let retained = Buffer.alloc(0)
    let byteLength = 0
    let settled = false
    const cleanup = (): void => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('close', onClose)
      singleChunk = null
      retained = Buffer.alloc(0)
      // Absorb late IncomingMessage errors after cleanup so they cannot become unhandled.
      req.on('error', ignoreSettledRequestError)
    }
    const settleResolve = (value: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve(value)
    }
    const settleReject = (error: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      reject(error)
    }
    const onData = (chunk: Buffer): void => {
      if (chunk.length === 0) {
        return
      }
      // Bound bytes, including after rejection; UTF-16 length would undercount non-ASCII bodies.
      const nextByteLength = byteLength + chunk.length
      if (nextByteLength > HOOK_REQUEST_MAX_BYTES) {
        settleReject(new HookRequestPayloadTooLargeError())
        return
      }
      if (byteLength === 0) {
        singleChunk = chunk
        byteLength = nextByteLength
        return
      }
      if (retained.length < nextByteLength) {
        const declared =
          retained.length === 0 ? parsePositiveContentLength(req.headers['content-length']) : 0
        // Never reserve beyond HOOK_REQUEST_INITIAL_BUFFER_BYTES ahead of received bytes.
        const initialCapacity =
          retained.length === 0
            ? declared > 0
              ? Math.min(declared, HOOK_REQUEST_INITIAL_BUFFER_BYTES)
              : HOOK_REQUEST_INITIAL_BUFFER_BYTES
            : retained.length * 2
        const nextCapacity = Math.min(
          HOOK_REQUEST_MAX_BYTES,
          Math.max(initialCapacity, nextByteLength)
        )
        const next = Buffer.allocUnsafe(nextCapacity)
        if (singleChunk) {
          singleChunk.copy(next, 0, 0, byteLength)
          singleChunk = null
        } else {
          retained.copy(next, 0, 0, byteLength)
        }
        retained = next
      }
      chunk.copy(retained, byteLength)
      byteLength = nextByteLength
    }
    const onEnd = (): void => {
      try {
        const body = singleChunk
          ? singleChunk.toString('utf8', 0, byteLength)
          : retained.toString('utf8', 0, byteLength)
        const contentType = req.headers['content-type'] ?? ''
        if (typeof contentType === 'string' && contentType.includes('application/json')) {
          settleResolve(body ? parseAgentHookJson(body) : {})
          return
        }
        if (
          typeof contentType === 'string' &&
          contentType.includes('application/x-www-form-urlencoded')
        ) {
          settleResolve(parseFormEncodedBody(body))
          return
        }
        // Managed scripts send JSON or form data; unknown content types retain JSON compatibility.
        settleResolve(body ? parseAgentHookJson(body) : {})
      } catch (error) {
        settleReject(error)
      }
    }
    // Classify incomplete Content-Length on error and close: peer RST and local destroy take different paths (#11217).
    const settleUnfinished = (fallback: Error): void => {
      settleReject(
        classifyTruncatedHookRequest(req.headers['content-length'], byteLength) ?? fallback
      )
    }
    const onError = (err: Error): void => {
      settleUnfinished(err)
    }
    // Slowloris destroy may emit only close; settle it to release buffers.
    const onClose = (): void => {
      settleUnfinished(new Error('aborted'))
    }
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('close', onClose)
  })
}

export function ignoreSettledRequestError(): void {}
