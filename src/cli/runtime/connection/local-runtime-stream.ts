import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
import { findTransport } from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  isKeepaliveFrame,
  RuntimeRpcEnvelopeSchema
} from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { daemonSocketDirIsTrusted } from '../../../main/daemon/endpoint/publication/daemon-socket-endpoint-path'
import { readMetadata } from '../profile/metadata'
import type { RuntimeSourceFence } from './runtime-source-fence'
import { RuntimeClientError, RuntimeRpcFailureError } from './types'
import {
  RUNTIME_STREAM_REQUEST_TIMEOUT_MS,
  type RuntimeStream,
  type RuntimeStreamCallbacks,
  type RuntimeStreamEnd
} from './runtime-stream-types'

type Pending = {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

/** Opens `method` as a stream on the local runtime socket; requests share that socket. */
export async function openLocalRuntimeStream(
  userDataPath: string,
  fence: RuntimeSourceFence,
  method: string,
  params: unknown,
  callbacks: RuntimeStreamCallbacks
): Promise<RuntimeStream> {
  const metadata = readMetadata(userDataPath)
  const transport = findTransport(metadata, 'unix', 'named-pipe')
  if (!transport) {
    throw new RuntimeClientError('runtime_unavailable', 'No local Orca runtime socket was found.')
  }
  // Every line carries it, so a runtime another profile took over refuses the stream and its input.
  const expectedRuntimeSource = await fence.check(metadata, method)
  // A relocated socket lives in shared /tmp; never send the auth token to a planted listener.
  if (transport.kind === 'unix' && !daemonSocketDirIsTrusted(transport.endpoint)) {
    throw new RuntimeClientError(
      'runtime_unavailable',
      'Orca runtime socket directory is not private to this user.'
    )
  }
  const socket = createConnection(transport.endpoint)
  const streamId = randomUUID()
  const pending = new Map<string, Pending>()
  let buffered = ''
  let settle: (end: RuntimeStreamEnd) => void = () => {}
  let done = false
  const ended = new Promise<RuntimeStreamEnd>((resolve) => {
    settle = resolve
  })
  const finish = (end: RuntimeStreamEnd): void => {
    if (done) {
      return
    }
    done = true
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new RuntimeClientError('runtime_unavailable', 'The Orca connection closed.'))
    }
    pending.clear()
    socket.destroy()
    settle(end)
  }
  const write = (id: string, requestMethod: string, requestParams: unknown, stream: boolean) => {
    const line = JSON.stringify({
      id,
      authToken: metadata.authToken,
      method: requestMethod,
      params: requestParams,
      expectedRuntimeSource,
      ...(stream ? { stream: true } : {})
    })
    socket.write(`${line}\n`)
  }
  const handleLine = (line: string): void => {
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      finish({ kind: 'error', error: invalidFrame() })
      return
    }
    // Base64 binary envelopes carry no id; this client never asks for them.
    if (isKeepaliveFrame(raw) || (typeof raw === 'object' && raw !== null && 'binary' in raw)) {
      return
    }
    const parsed = RuntimeRpcEnvelopeSchema.safeParse(raw)
    if (!parsed.success || '_keepalive' in parsed.data) {
      finish({ kind: 'error', error: invalidFrame() })
      return
    }
    const frame = parsed.data
    if (frame._meta?.runtimeId && frame._meta.runtimeId !== metadata.runtimeId) {
      finish({ kind: 'disconnected' })
      return
    }
    if (frame.id === streamId) {
      if (frame.ok) {
        callbacks.onFrame(frame.result)
      } else {
        finish({ kind: 'error', error: new RuntimeRpcFailureError(frame) })
      }
      return
    }
    const entry = pending.get(frame.id)
    if (!entry) {
      return
    }
    pending.delete(frame.id)
    clearTimeout(entry.timer)
    if (frame.ok) {
      entry.resolve(frame.result)
    } else {
      entry.reject(new RuntimeRpcFailureError(frame))
    }
  }
  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => {
    buffered += chunk
    let newline = buffered.indexOf('\n')
    while (newline !== -1 && !done) {
      const line = buffered.slice(0, newline).trim()
      buffered = buffered.slice(newline + 1)
      if (line) {
        handleLine(line)
      }
      newline = buffered.indexOf('\n')
    }
  })
  socket.once('close', () => finish({ kind: 'disconnected' }))
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('error', (error) => {
      finish({ kind: 'disconnected' })
      reject(
        new RuntimeClientError('runtime_unavailable', `Could not connect to Orca: ${error.message}`)
      )
    })
  })
  // Errors after connect surface through `close`, which follows every socket error.
  socket.on('error', () => {})
  write(streamId, method, params, true)
  return {
    ended,
    close: () => finish({ kind: 'closed' }),
    request: (requestMethod: string, requestParams: unknown, timeoutMs?: number) =>
      new Promise<unknown>((resolve, reject) => {
        if (done) {
          reject(new RuntimeClientError('runtime_unavailable', 'The Orca connection closed.'))
          return
        }
        const id = randomUUID()
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(
            new RuntimeClientError('runtime_timeout', `Timed out waiting for ${requestMethod}.`)
          )
        }, timeoutMs ?? RUNTIME_STREAM_REQUEST_TIMEOUT_MS)
        pending.set(id, { resolve, reject, timer })
        write(id, requestMethod, requestParams, false)
      })
  }
}

function invalidFrame(): RuntimeClientError {
  return new RuntimeClientError(
    'invalid_runtime_response',
    'The Orca runtime returned an invalid stream frame.'
  )
}
