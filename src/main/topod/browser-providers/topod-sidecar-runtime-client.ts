import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  findTransport,
  type RuntimeMetadata
} from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { BrowserError } from '../../browser/browser-error'
import { daemonSocketDirIsTrustedAsync } from '../../daemon/endpoint/publication/daemon-socket-endpoint-path'
const SIDECAR_MAX_RESPONSE_BYTES = 64 * 1024 * 1024

const RuntimeResponse = lazyZodSchema(() =>
  z.discriminatedUnion('ok', [
    z.object({ id: z.string(), ok: z.literal(true), result: z.unknown() }).passthrough(),
    z
      .object({
        id: z.string(),
        ok: z.literal(false),
        error: z.object({ code: z.string(), message: z.string() }).passthrough()
      })
      .passthrough()
  ])
)

<<<<<<< HEAD:src/main/topod/browser-providers/topod-sidecar-runtime-client.ts
export async function sendTopodSidecarRequest(
  metadata: RuntimeMetadata,
  method: string,
  params: unknown,
  timeoutMs = 90_000
): Promise<unknown> {
=======
async function resolveTrustedSidecarEndpoint(metadata: RuntimeMetadata): Promise<string> {
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/orcad/browser-providers/orcad-sidecar-runtime-client.ts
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
  return transport.endpoint
}

export async function sendOrcadSidecarRequest(
  metadata: RuntimeMetadata,
  method: string,
  params: unknown,
  timeoutMs = 90_000
): Promise<unknown> {
  const endpoint = await resolveTrustedSidecarEndpoint(metadata)
  return await new Promise((resolve, reject) => {
    const socket = createConnection(endpoint)
    const requestId = randomUUID()
    let buffer = ''
    let retainedBytes = 0
    let settled = false
    const finish = (error: Error | null, result?: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      socket.end()
      if (error) {
        reject(error)
      } else {
        resolve(result)
      }
    }
    const timer = setTimeout(() => {
      socket.destroy()
      finish(new BrowserError('browser_timeout', 'Electron browser sidecar request timed out.'))
    }, timeoutMs)
    timer.unref?.()
    socket.setEncoding('utf8')
    socket.once('error', () => {
      finish(
        new BrowserError(
          BROWSER_UNAVAILABLE_ERROR_CODE,
          'Could not connect to Electron browser sidecar.'
        )
      )
    })
    socket.once('close', () => {
      finish(
        new BrowserError(
          BROWSER_UNAVAILABLE_ERROR_CODE,
          'Electron browser sidecar closed before responding.'
        )
      )
    })
    socket.on('data', (chunk: string) => {
      buffer += chunk
      retainedBytes += Buffer.byteLength(chunk, 'utf8')
      if (retainedBytes > SIDECAR_MAX_RESPONSE_BYTES) {
        socket.destroy()
        finish(new BrowserError('browser_error', 'Electron browser sidecar response is too large.'))
        return
      }
      // Avoid repeatedly flattening partial-line buffers.
      if (!chunk.includes('\n')) {
        return
      }
      let newline = buffer.indexOf('\n')
      while (newline !== -1 && !settled) {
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
          finish(
            new BrowserError('browser_error', 'Electron browser sidecar returned invalid JSON.')
          )
          return
        }
        if (raw && typeof raw === 'object' && '_keepalive' in raw) {
          timer.refresh()
          continue
        }
        const parsed = RuntimeResponse.safeParse(raw)
        if (!parsed.success || parsed.data.id !== requestId) {
          finish(
            new BrowserError(
              'browser_error',
              'Electron browser sidecar returned an invalid response.'
            )
          )
          return
        }
        if (!parsed.data.ok) {
          const { code, message, data } = parsed.data.error
          finish(new BrowserError(code, message, data))
          return
        }
        finish(null, parsed.data.result)
      }
    })
    socket.on('connect', () => {
      socket.write(
        `${JSON.stringify({
          id: requestId,
          authToken: metadata.authToken,
          method,
          params
        })}\n`
      )
    })
  })
}

const SidecarBinaryFrame = lazyZodSchema(() =>
  z.object({ ok: z.literal(true), binary: z.string() })
)

export type OrcadSidecarStreamHandle = {
  close: () => void
  done: Promise<void>
  sendAck: (sidecarSubscriptionId: string, seq: number) => boolean
}

export async function openOrcadSidecarStream(
  metadata: RuntimeMetadata,
  method: string,
  params: unknown,
  callbacks: {
    onEvent: (result: unknown) => void
    onBinary: (bytes: Uint8Array) => void
    onError: (error: Error) => void
  }
): Promise<OrcadSidecarStreamHandle> {
  const socket = createConnection(await resolveTrustedSidecarEndpoint(metadata))
  const requestId = randomUUID()
  const ackPrefix = `${requestId}:ack:`
  let ackCounter = 0
  let buffer = ''
  let retainedBytes = 0
  let closed = false
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const close = (): void => {
    if (closed) {
      return
    }
    closed = true
    socket.destroy()
    resolveDone()
  }
  const sendAck = (sidecarSubscriptionId: string, seq: number): boolean => {
    if (closed || socket.destroyed || !socket.writable) {
      return false
    }
    socket.write(
      `${JSON.stringify({
        id: `${ackPrefix}${++ackCounter}`,
        authToken: metadata.authToken,
        method: 'browser.screencast.ack',
        params: { subscriptionId: sidecarSubscriptionId, seq }
      })}\n`
    )
    return true
  }
  const fail = (error: Error): void => {
    if (!closed) {
      callbacks.onError(error)
      close()
    }
  }
  socket.setEncoding('utf8')
  socket.on('error', () =>
    fail(
      new BrowserError(
        BROWSER_UNAVAILABLE_ERROR_CODE,
        'Could not connect to Electron browser sidecar.'
      )
    )
  )
  socket.once('close', () => {
    if (!closed) {
      closed = true
      resolveDone()
    }
  })
  socket.on('data', (chunk: string) => {
    if (closed) {
      return
    }
    buffer += chunk
    retainedBytes += Buffer.byteLength(chunk, 'utf8')
    if (retainedBytes > SIDECAR_MAX_RESPONSE_BYTES) {
      fail(new BrowserError('browser_error', 'Electron browser sidecar stream frame is too large.'))
      return
    }
    if (!chunk.includes('\n')) {
      return
    }
    let newline = buffer.indexOf('\n')
    while (newline !== -1 && !closed) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
      if (!line.trim()) {
        continue
      }
      let raw: unknown
      try {
        raw = JSON.parse(line)
      } catch {
        fail(new BrowserError('browser_error', 'Electron browser sidecar returned invalid JSON.'))
        return
      }
      if (raw && typeof raw === 'object' && '_keepalive' in raw) {
        continue
      }
      const binary = SidecarBinaryFrame.safeParse(raw)
      if (binary.success) {
        callbacks.onBinary(Buffer.from(binary.data.binary, 'base64'))
        continue
      }
      const parsed = RuntimeResponse.safeParse(raw)
      if (!parsed.success) {
        fail(
          new BrowserError(
            'browser_error',
            'Electron browser sidecar returned an invalid stream response.'
          )
        )
        return
      }
      if (parsed.data.id.startsWith(ackPrefix)) {
        continue
      }
      if (parsed.data.id !== requestId) {
        fail(new BrowserError('browser_error', 'Electron browser sidecar returned wrong id.'))
        return
      }
      if (!parsed.data.ok) {
        fail(
          new BrowserError(
            parsed.data.error.code,
            parsed.data.error.message,
            parsed.data.error.data
          )
        )
        return
      }
      callbacks.onEvent(parsed.data.result)
    }
    retainedBytes = Buffer.byteLength(buffer, 'utf8')
  })
  socket.on('connect', () => {
    if (!closed) {
      socket.write(
        `${JSON.stringify({ id: requestId, authToken: metadata.authToken, method, stream: true, params })}\n`
      )
    }
  })
  return { close, done, sendAck }
}
