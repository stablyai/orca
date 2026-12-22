import {
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL
} from '../../../shared/backend/backend-runtime-contract'
import { SHUTDOWN_CHECKPOINT_FLUSH_DEADLINE_MS } from '../../core-desktop/renderer-shutdown-checkpoint-constants'
import type {
  RendererShutdownCapture,
  RendererShutdownCheckpointService,
  ShutdownCheckpointResult
} from '../../core-desktop/renderer-shutdown-checkpoint-service'
import type { WindowWriteAttribution } from '../../observability/window-write-attribution'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type BackendShutdownCheckpointClient = RendererShutdownCheckpointService & {
  awaitPending(): Promise<void>
}

function isShutdownCheckpointResult(value: unknown): value is ShutdownCheckpointResult {
  return (
    typeof value === 'object' && value !== null && 'ok' in value && typeof value.ok === 'boolean'
  )
}

/** Answers beforeunload sync staging immediately and forwards durability to the backend control channel. */
export function createBackendShutdownCheckpointService(
  backend: BackendRuntimeControlClient,
  deadlineMs = SHUTDOWN_CHECKPOINT_FLUSH_DEADLINE_MS
): BackendShutdownCheckpointClient {
  const inFlight = new Set<Promise<ShutdownCheckpointResult>>()
  return {
    stage(
      capture: RendererShutdownCapture,
      senderWindowKey?: string,
      writer?: WindowWriteAttribution
    ) {
      const controller = new AbortController()
      let timer: ReturnType<typeof setTimeout> | null = null
      const timeout = new Promise<ShutdownCheckpointResult>((resolve) => {
        timer = setTimeout(() => {
          controller.abort()
          resolve({ ok: false })
        }, deadlineMs)
        timer.unref?.()
      })
      const rpc = backend
        .callRuntimeControl(
          BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
          {
            channel: BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
            senderId: writer?.webContentsId ?? 0,
            args: [capture, senderWindowKey, writer]
          },
          controller.signal
        )
        .then((result): ShutdownCheckpointResult =>
          isShutdownCheckpointResult(result) ? result : { ok: false }
        )
        .catch((): ShutdownCheckpointResult => ({ ok: false }))
      const durable = Promise.race([rpc, timeout]).finally(() => {
        if (timer) {
          clearTimeout(timer)
        }
        inFlight.delete(durable)
      })
      inFlight.add(durable)
      return { staged: { ok: true }, durable }
    },
    async awaitPending(): Promise<void> {
      while (inFlight.size > 0) {
        await Promise.allSettled(inFlight)
      }
    }
  }
}
