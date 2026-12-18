import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
import {
  findTransport,
  type RuntimeMetadata
} from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import type {
  ExpectedRuntimeSource,
  RuntimeRpcResponse
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  isKeepaliveFrame,
  RuntimeRpcEnvelopeSchema
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { isEndResult } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-protocol'
import { MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES } from '../../../shared/remote-runtime/rpc/local-runtime-rpc-limits'
import { MAX_TIMER_DELAY_MS, isSafeTimerDelayMs } from '../../../shared/concurrency/timer-delay'
import {
  abortSignalReason,
  throwIfSignalAborted
} from '../../../shared/concurrency/abort-signal-reason'
import { daemonSocketDirIsTrusted } from '../../../main/daemon/endpoint/publication/daemon-socket-endpoint-path'
import { runtimeAccessDeniedError } from './runtime-access-denied'
import { RuntimeClientError, RuntimeRpcFailureError } from './types'

export type LocalRuntimeStreamCallbacks<TResult> = {
  onResponse: (response: RuntimeRpcResponse<TResult>) => void
  onError: (error: Error) => void
  onClose: () => void
}

export async function openLocalRuntimeStream<TResult>(
  metadata: RuntimeMetadata,
  method: string,
  params: unknown,
  timeoutMs: number,
  callbacks: LocalRuntimeStreamCallbacks<TResult>,
  expectedRuntimeSource?: ExpectedRuntimeSource,
  signal?: AbortSignal
): Promise<{ unsubscribe: () => void }> {
  throwIfSignalAborted(signal)
  if (!isSafeTimerDelayMs(timeoutMs)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Runtime request timeout must be an integer between 0 and ${MAX_TIMER_DELAY_MS}ms.`
    )
  }
  const transport = findTransport(metadata, 'unix', 'named-pipe')
  if (!transport) {
    throw new RuntimeClientError(
      'runtime_unavailable',
      'No compatible transport in runtime metadata.'
    )
  }
  // Never send authToken to a planted socket in a shared directory.
  if (transport.kind === 'unix' && !daemonSocketDirIsTrusted(transport.endpoint)) {
    throw new RuntimeClientError(
      'runtime_unavailable',
      'Orca runtime socket directory is not private to this user.'
    )
  }
  const requestId = randomUUID()
  const serialized = `${JSON.stringify({ id: requestId, authToken: metadata.authToken, method, params, stream: true, expectedRuntimeSource })}\n`
  if (Buffer.byteLength(serialized, 'utf8') > MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Serialized request exceeds ${MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES}-byte local limit.`
    )
  }

  return await new Promise((resolve, reject) => {
    const socket = createConnection(transport.endpoint)
    let opened = false
    let closed = false
    let pending = ''
    const invalidFrame = (msg: string) => new RuntimeClientError('invalid_runtime_response', msg)

    const connectTimer = setTimeout(() => {
      failStream(new RuntimeClientError('runtime_timeout', 'Timed out connecting to Orca stream.'))
    }, timeoutMs)

    const closeSocket = (): void => {
      closed = true
      pending = ''
      clearTimeout(connectTimer)
      signal?.removeEventListener('abort', onAbort)
      socket.destroy()
    }
    const onAbort = (): void => {
      if (closed) {
        return
      }
      const wasOpen = opened
      closeSocket()
      if (wasOpen) {
        callbacks.onClose()
      } else {
        reject(abortSignalReason(signal!))
      }
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
      return
    }
    const failStream = (error: Error): void => {
      if (closed) {
        return
      }
      closeSocket()
      if (opened) {
        callbacks.onError(error)
      } else {
        reject(error)
      }
    }

    socket.setEncoding('utf8')
    socket.once('error', (error) => {
      failStream(
        runtimeAccessDeniedError(error) ??
          new RuntimeClientError('runtime_unavailable', 'This terminal could not connect to Orca.')
      )
    })
    socket.once('close', () => {
      if (closed) {
        return
      }
      closeSocket()
      if (opened) {
        callbacks.onClose()
      } else {
        reject(new RuntimeClientError('runtime_unavailable', 'Orca closed before stream opened.'))
      }
    })

    // Snapshots can exceed 1 MiB (~2 MiB history page budget); do not cap inbound lines here.
    socket.on('data', (chunk: string) => {
      pending += chunk
      let nl = pending.indexOf('\n')
      while (nl !== -1 && !closed) {
        const line = pending.slice(0, nl).trim()
        pending = pending.slice(nl + 1)
        nl = pending.indexOf('\n')
        if (!line) {
          continue
        }
        let raw: unknown
        try {
          raw = JSON.parse(line)
        } catch {
          failStream(invalidFrame('Orca runtime returned an invalid response frame.'))
          return
        }
        if (isKeepaliveFrame(raw)) {
          continue
        }
        const parsed = RuntimeRpcEnvelopeSchema.safeParse(raw)
        if (!parsed.success) {
          failStream(invalidFrame('Orca runtime returned an invalid response frame.'))
          return
        }
        if ('_keepalive' in parsed.data) {
          continue
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RuntimeRpcEnvelopeSchema validated the envelope and the caller owns TResult's shape.
        const response = parsed.data as RuntimeRpcResponse<TResult>
        if (response.id !== requestId) {
          failStream(invalidFrame('Orca runtime returned a mismatched response id.'))
          return
        }
        if (response._meta?.runtimeId && response._meta.runtimeId !== metadata.runtimeId) {
          failStream(
            new RuntimeClientError('runtime_unavailable', 'Orca runtime changed mid-stream.')
          )
          return
        }
        if (response.ok === false) {
          failStream(new RuntimeRpcFailureError(response))
          return
        }
        const isStreamingFrame =
          typeof raw === 'object' && raw !== null && 'streaming' in raw && raw.streaming === true
        callbacks.onResponse(response)
        if (!isStreamingFrame || isEndResult(response.result)) {
          if (!closed) {
            closeSocket()
            callbacks.onClose()
          }
          return
        }
      }
    })

    socket.on('connect', () => {
      if (closed) {
        return
      }
      opened = true
      clearTimeout(connectTimer)
      socket.write(serialized)
      resolve({
        unsubscribe: () => {
          if (!closed) {
            closeSocket()
          }
        }
      })
    })
  })
}
