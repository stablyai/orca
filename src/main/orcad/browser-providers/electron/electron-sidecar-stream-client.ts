import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import {
  findTransport,
  type RuntimeMetadata
} from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { BrowserError } from '../../../browser/browser-error'
import { daemonSocketDirIsTrustedAsync } from '../../../daemon/endpoint/publication/daemon-socket-endpoint-path'

// Streaming frames ride as base64 NDJSON lines; bound the partial-line buffer like the unary client.
const SIDECAR_MAX_STREAM_BUFFER_BYTES = 64 * 1024 * 1024
// A unary request on the stream socket (frame acks) must not strand its promise if the sidecar
// never answers; bound it like sendOrcadSidecarRequest does for standalone unary calls.
const SIDECAR_UNARY_DEADLINE_MS = 90_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export type OrcadSidecarStreamHandlers = {
  /** Every streaming event after `ready` (pointer, driver, downloads, ...). */
  onEvent: (event: Record<string, unknown>) => void
  /** One decoded binary screencast frame. */
  onFrame: (bytes: Uint8Array) => void
  /** The stream ended: an `end` event, or the socket closed after ready. */
  onEnd: () => void
}

export type OrcadSidecarStreamOpen = {
  stream: OrcadSidecarStream
  /** The `{ type: 'ready' }` event that resolved this open. */
  ready: Record<string, unknown>
}

export type OrcadSidecarStream = {
  /** Destroy the socket; the sidecar aborts the stream dispatch on close. */
  close: () => void
  /** A unary request on this same connection (frame acks); resolves with its result.
   *  `deadlineMs` overrides the default backstop that rejects a request the sidecar never answers. */
  sendUnary: (method: string, params: unknown, deadlineMs?: number) => Promise<unknown>
}

type PendingUnary = {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  /** Deadline backstop; cleared when the matching reply lands or the stream closes. */
  timer: NodeJS.Timeout
}

/** Open a dedicated local socket for one streaming RPC; resolves once the sidecar emits `ready`. */
export async function openOrcadSidecarStream(
  metadata: RuntimeMetadata,
  method: string,
  params: unknown,
  handlers: OrcadSidecarStreamHandlers,
  readyTimeoutMs = 30_000,
  signal?: AbortSignal
): Promise<OrcadSidecarStreamOpen> {
  const transport = findTransport(metadata, 'unix', 'named-pipe')
  if (!transport) {
    throw new BrowserError(
      BROWSER_UNAVAILABLE_ERROR_CODE,
      'Electron browser sidecar has no local RPC transport.'
    )
  }
  // A relocated socket lives in shared /tmp; never send the auth token to a planted listener.
  if (transport.kind === 'unix' && !(await daemonSocketDirIsTrustedAsync(transport.endpoint))) {
    throw new BrowserError(
      BROWSER_UNAVAILABLE_ERROR_CODE,
      'Electron browser sidecar socket directory is not private to this user.'
    )
  }
  return await new Promise<OrcadSidecarStreamOpen>((resolveOpen, rejectOpen) => {
    // The caller gave up before the stream opened: never connect, never send the auth token.
    if (signal?.aborted) {
      rejectOpen(
        new BrowserError(
          BROWSER_UNAVAILABLE_ERROR_CODE,
          'Electron browser sidecar stream was cancelled before it became ready.'
        )
      )
      return
    }
    const socket = createConnection(transport.endpoint)
    const streamId = randomUUID()
    const pendingUnary = new Map<string, PendingUnary>()
    let buffer = ''
    let retainedBytes = 0
    // One-way lifecycle: open resolves at `ready`; after that a single `onEnd` closes the stream.
    let ready = false
    let ended = false

    const rejectPendingUnary = (error: Error): void => {
      for (const pending of pendingUnary.values()) {
        clearTimeout(pending.timer)
        pending.reject(error)
      }
      pendingUnary.clear()
    }
    // Settle exactly once: before ready the open promise rejects, after it the stream ends.
    // In-flight unary requests reject either way, so a post-ready close cannot strand their acks.
    const closeStream = (beforeReadyError: BrowserError | null): void => {
      if (ended) {
        return
      }
      ended = true
      clearTimeout(readyTimer)
      const error =
        beforeReadyError ??
        new BrowserError(
          BROWSER_UNAVAILABLE_ERROR_CODE,
          ready
            ? 'Electron browser sidecar stream closed.'
            : 'Electron browser sidecar stream closed before the stream became ready.'
        )
      rejectPendingUnary(error)
      if (ready) {
        handlers.onEnd()
      } else {
        rejectOpen(error)
      }
      socket.destroy()
    }
    const streamError = (raw: Record<string, unknown>): BrowserError => {
      const error = isRecord(raw.error) ? raw.error : undefined
      const code = error?.code
      const message = error?.message
      return new BrowserError(
        typeof code === 'string' ? code : 'browser_error',
        typeof message === 'string' ? message : 'Electron browser sidecar stream failed.'
      )
    }
    const settleFailure = (error: BrowserError): void => {
      closeStream(ready ? null : error)
    }
    // A wedged sidecar must not hang the caller forever; the unary client bounds requests alike.
    const readyTimer = setTimeout(() => {
      settleFailure(
        new BrowserError(
          'browser_timeout',
          'Electron browser sidecar did not become ready in time.'
        )
      )
    }, readyTimeoutMs)
    readyTimer.unref?.()

    // A caller that aborts or disconnects during startup must not leave the sidecar connection
    // open; once ready the caller owns the stream and this listener stands down.
    signal?.addEventListener(
      'abort',
      () => {
        if (!ready && !ended) {
          closeStream(
            new BrowserError(
              BROWSER_UNAVAILABLE_ERROR_CODE,
              'Electron browser sidecar stream was cancelled before it became ready.'
            )
          )
        }
      },
      { once: true }
    )

    socket.setEncoding('utf8')
    socket.once('error', () => {
      settleFailure(
        new BrowserError(
          BROWSER_UNAVAILABLE_ERROR_CODE,
          'Could not connect to Electron browser sidecar.'
        )
      )
    })
    socket.once('close', () => {
      settleFailure(
        new BrowserError(
          BROWSER_UNAVAILABLE_ERROR_CODE,
          'Electron browser sidecar closed before the stream became ready.'
        )
      )
    })
    socket.on('data', (chunk: string) => {
      buffer += chunk
      retainedBytes += Buffer.byteLength(chunk, 'utf8')
      if (retainedBytes > SIDECAR_MAX_STREAM_BUFFER_BYTES) {
        settleFailure(
          new BrowserError('browser_error', 'Electron browser sidecar stream is too large.')
        )
        return
      }
      if (!chunk.includes('\n')) {
        return
      }
      let newline = buffer.indexOf('\n')
      while (newline !== -1 && !ended) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        retainedBytes = Buffer.byteLength(buffer, 'utf8')
        newline = buffer.indexOf('\n')
        if (!line.trim()) {
          continue
        }
        let raw: unknown
        try {
          raw = JSON.parse(line)
        } catch {
          settleFailure(
            new BrowserError('browser_error', 'Electron browser sidecar returned invalid JSON.')
          )
          return
        }
        handleLine(raw)
      }
    })
    socket.on('connect', () => {
      socket.write(
        `${JSON.stringify({ id: streamId, authToken: metadata.authToken, method, params, stream: true })}\n`
      )
    })

    const handleLine = (raw: unknown): void => {
      if (ended) {
        return
      }
      if (!isRecord(raw)) {
        return
      }
      if ('_keepalive' in raw) {
        return
      }
      if (typeof raw.binary === 'string') {
        handlers.onFrame(Buffer.from(raw.binary, 'base64'))
        return
      }
      if (typeof raw.id !== 'string') {
        return
      }
      const pending = pendingUnary.get(raw.id)
      if (pending) {
        pendingUnary.delete(raw.id)
        clearTimeout(pending.timer)
        if (raw.ok === true) {
          pending.resolve(raw.result)
        } else {
          pending.reject(streamError(raw))
        }
        return
      }
      if (raw.id !== streamId) {
        return
      }
      if (raw.ok === false) {
        settleFailure(streamError(raw))
        return
      }
      const result = raw.result
      if (!isRecord(result)) {
        return
      }
      const event = result
      if (!ready) {
        if (event.type !== 'ready') {
          return
        }
        ready = true
        clearTimeout(readyTimer)
        const stream: OrcadSidecarStream = {
          close: () => closeStream(null),
          sendUnary: (unaryMethod, unaryParams, deadlineMs) =>
            new Promise((resolveUnary, rejectUnary) => {
              if (socket.destroyed || !socket.writable) {
                rejectUnary(
                  new BrowserError(
                    BROWSER_UNAVAILABLE_ERROR_CODE,
                    'Electron browser sidecar stream is closed.'
                  )
                )
                return
              }
              const unaryId = randomUUID()
              const timer = setTimeout(() => {
                pendingUnary.delete(unaryId)
                rejectUnary(
                  new BrowserError('browser_timeout', 'Electron browser sidecar request timed out.')
                )
              }, deadlineMs ?? SIDECAR_UNARY_DEADLINE_MS)
              timer.unref?.()
              pendingUnary.set(unaryId, { resolve: resolveUnary, reject: rejectUnary, timer })
              socket.write(
                `${JSON.stringify({ id: unaryId, authToken: metadata.authToken, method: unaryMethod, params: unaryParams })}\n`
              )
            })
        }
        resolveOpen({ stream, ready: event })
        return
      }
      if (event.type === 'end') {
        closeStream(null)
        return
      }
      handlers.onEvent(event)
    }
  })
}
