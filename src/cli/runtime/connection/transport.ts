import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
import {
  findTransport,
  type RuntimeMetadata
} from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import type {
  ExpectedRuntimeSource,
  RuntimeOrchestrationEnvelope,
  RuntimeRequestSelection,
  RuntimeRpcResponse
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  isKeepaliveFrame,
  parseRuntimeRpcEnvelope
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope-parse'
import { RuntimeClientError, RuntimeRpcFailureError } from './types'

import { MAX_TIMER_DELAY_MS, isSafeTimerDelayMs } from '../../../shared/concurrency/timer-delay'
import { runtimeAccessDeniedError } from './runtime-access-denied'
import { MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES } from '../../../shared/remote-runtime/rpc/local-runtime-rpc-limits'
import { daemonSocketDirIsTrusted } from '../../../main/daemon/endpoint/publication/daemon-socket-endpoint-path'

// Agents read these; a blip must not send them to `orca open`, which raises the window.
const TRANSIENT_DISCONNECT_NEXT_STEPS = [
  'Orca is usually busy or restarting: wait a few seconds, then retry. If the command changes something, first check whether it already took effect, and retry with the request ID this error names, if any.',
  "Do not run 'orca open' to recover. Run it only if the user asks, or if 'orca status --json' reports Orca is not running or still cannot connect after about 30 seconds of retries."
]

function cancelledLocalError(requestWritten: boolean): RuntimeClientError {
  return new RuntimeClientError(
    'runtime_unavailable',
    'Request cancelled before the Orca runtime responded.',
    requestWritten ? undefined : { requestSent: false }
  )
}

export async function sendRequest<TResult>(
  metadata: RuntimeMetadata,
  method: string,
  params: unknown,
  timeoutMs: number,
  envelope?: RuntimeOrchestrationEnvelope,
  // Federation forwards envelopes; the runtime fence must stay local.
  expectedRuntimeSource?: ExpectedRuntimeSource,
  options: {
    classifySocketError?: (error: Error) => RuntimeClientError | null
    requestSelection?: RuntimeRequestSelection
    signal?: AbortSignal
    /** When set, opens a streaming request (`stream: true`) and forwards every response frame. */
    onStreamResponse?: (response: RuntimeRpcResponse<TResult>) => void
  } = {}
): Promise<RuntimeRpcResponse<TResult>> {
  const {
    classifySocketError = runtimeAccessDeniedError,
    requestSelection,
    signal,
    onStreamResponse
  } = options
  if (!isSafeTimerDelayMs(timeoutMs)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Runtime request timeout must be an integer between 0 and ${MAX_TIMER_DELAY_MS}ms.`
    )
  }
  return await new Promise((resolve, reject) => {
    const transport = findTransport(metadata, 'unix', 'named-pipe')
    if (!transport) {
      reject(
        new RuntimeClientError(
          'runtime_unavailable',
          'No compatible transport found in Orca runtime metadata.'
        )
      )
      return
    }
    // A relocated socket lives in shared /tmp; never send the auth token to a planted listener.
    if (transport.kind === 'unix' && !daemonSocketDirIsTrusted(transport.endpoint)) {
      reject(
        new RuntimeClientError(
          'runtime_unavailable',
          'Orca runtime socket directory is not private to this user.'
        )
      )
      return
    }
    const socket = createConnection(transport.endpoint)
    let lineSegments: string[] = []
    let settled = false
    const requestId = randomUUID()
    const statusRequestId = requestSelection ? randomUUID() : null
    let awaitingStatus = statusRequestId !== null
    let selectedParams = params
    // Until the request itself is written, a timeout proves it never reached the runtime.
    let requestWritten = false

    const timeout = setTimeout(() => {
      if (settled) {
        return
      }
      settled = true
      lineSegments = []
      socket.destroy()
      reject(
        new RuntimeClientError(
          'runtime_timeout',
          'Timed out waiting for the Orca runtime to respond.',
          requestWritten ? undefined : { requestSent: false }
        )
      )
    }, timeoutMs)

    const finish = (
      result: { ok: true; response: RuntimeRpcResponse<TResult> } | { ok: false; error: Error },
      destroy = false
    ): void => {
      if (settled) {
        return
      }
      settled = true
      lineSegments = []
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onAbort)
      if (destroy) {
        socket.destroy()
      } else {
        socket.end()
      }
      if (result.ok === false) {
        reject(result.error)
      } else {
        resolve(result.response)
      }
    }
    const onAbort = (): void =>
      finish({ ok: false, error: cancelledLocalError(requestWritten) }, true)
    if (signal?.aborted) {
      return onAbort()
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    socket.setEncoding('utf8')
    socket.once('error', (error) => {
      finish({
        ok: false,
        // Access denial does not establish that the app is dead.
        error:
          classifySocketError(error) ??
          new RuntimeClientError(
            'runtime_unavailable',
            'This terminal could not connect to Orca.',
            { nextSteps: TRANSIENT_DISCONNECT_NEXT_STEPS }
          )
      })
    })
    // A clean close without a terminal frame must reject rather than wait for the timeout.
    socket.once('close', () => {
      finish({
        ok: false,
        error: new RuntimeClientError(
          'runtime_unavailable',
          'Orca closed the connection before responding.',
          { nextSteps: TRANSIENT_DISCONNECT_NEXT_STEPS }
        )
      })
    })
    socket.on('data', (chunk: string) => {
      let cursor = 0
      while (cursor < chunk.length && !settled) {
        const newlineIndex = chunk.indexOf('\n', cursor)
        if (newlineIndex === -1) {
          lineSegments.push(chunk.slice(cursor))
          return
        }
        const segment = chunk.slice(cursor, newlineIndex)
        let line = segment
        if (lineSegments.length > 0) {
          lineSegments.push(segment)
          line = lineSegments.join('')
          lineSegments = []
        }
        cursor = newlineIndex + 1
        if (line.trim().length === 0) {
          continue
        }

        let raw: unknown
        try {
          raw = JSON.parse(line)
        } catch {
          finish({
            ok: false,
            error: new RuntimeClientError(
              'invalid_runtime_response',
              'The Orca runtime returned an invalid response frame.'
            )
          })
          return
        }

        // Keepalives refresh the idle timeout without a full envelope validation.
        if (isKeepaliveFrame(raw)) {
          timeout.refresh()
          continue
        }

        // Validate the envelope at the boundary; callers remain responsible for TResult’s shape.
        const frame = parseRuntimeRpcEnvelope(raw)
        if (!frame) {
          finish({
            ok: false,
            error: new RuntimeClientError(
              'invalid_runtime_response',
              'The Orca runtime returned an invalid response frame.'
            )
          })
          return
        }

        if ('_keepalive' in frame) {
          timeout.refresh()
          continue
        }

        const response = frame as RuntimeRpcResponse<TResult>
        if (response.id !== (awaitingStatus ? statusRequestId : requestId)) {
          finish({
            ok: false,
            error: new RuntimeClientError(
              'invalid_runtime_response',
              'The Orca runtime returned a mismatched response id.'
            )
          })
          return
        }
        if (response._meta?.runtimeId && response._meta.runtimeId !== metadata.runtimeId) {
          finish({
            ok: false,
            error: new RuntimeClientError(
              'runtime_unavailable',
              'The Orca runtime changed while the request was in flight.',
              { nextSteps: ['Retry the command.'] }
            )
          })
          return
        }
        if (awaitingStatus) {
          try {
            if (frame.ok === false) {
              throw new RuntimeRpcFailureError(frame)
            }
            selectedParams = requestSelection?.paramsForStatus(frame.result)
          } catch (error) {
            finish({ ok: false, error: error instanceof Error ? error : new Error(String(error)) })
            return
          }
          awaitingStatus = false
          send(requestId, method, selectedParams)
          continue
        }
        if (onStreamResponse) {
          timeout.refresh()
          onStreamResponse(response)
          continue
        }
        finish({ ok: true, response })
        return
      }
    })
    const send = (id: string, requestedMethod: string, requestedParams: unknown): void => {
      try {
        // The status pre-request carries no orchestration fields: it must not read as the request.
        const orchestration = id === requestId ? envelope : undefined
        const serialized = `${JSON.stringify({
          id,
          authToken: metadata.authToken,
          method: requestedMethod,
          params: requestedParams,
          ...(id === requestId && onStreamResponse ? { stream: true } : {}),
          orchestrationCapability: orchestration?.orchestrationCapability,
          orchestrationContractVersion: orchestration?.orchestrationContractVersion,
          orchestrationRequestId: orchestration?.orchestrationRequestId,
          compatibilityInvocationId: orchestration?.compatibilityInvocationId,
          orchestrationCompatibilityEvidence: orchestration?.orchestrationCompatibilityEvidence,
          memberCheckChat: orchestration?.memberCheckChat,
          expectedRuntimeSource
        })}\n`
        if (Buffer.byteLength(serialized, 'utf8') > MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES) {
          throw new RuntimeClientError(
            'invalid_argument',
            `The serialized runtime request exceeds the ${MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES}-byte local transport limit. Shorten the request before retrying.`,
            { effectsApplied: false, requestSent: false }
          )
        }
        if (id === requestId) {
          requestSelection?.onDispatch?.()
          requestWritten = true
        }
        socket.write(serialized)
      } catch (error) {
        finish({ ok: false, error: error instanceof Error ? error : new Error(String(error)) })
      }
    }
    socket.on('connect', () => {
      send(
        statusRequestId ?? requestId,
        statusRequestId ? 'status.get' : method,
        statusRequestId ? undefined : params
      )
    })
  })
}
