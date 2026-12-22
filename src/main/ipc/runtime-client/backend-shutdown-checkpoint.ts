import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL
} from '../../../shared/backend/backend-control-lane'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { SHUTDOWN_CHECKPOINT_FLUSH_DEADLINE_MS } from '../../core-desktop/renderer-shutdown-checkpoint-constants'
import type {
  RendererShutdownCapture,
  RendererShutdownCheckpointService,
  ShutdownCheckpointResult
} from '../../core-desktop/renderer-shutdown-checkpoint-service'
import type { WindowWriteAttribution } from '../../observability/window-write-attribution'
import { settleWithinMs } from '../../startup/quit/quit-teardown-deadline'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type BackendShutdownCheckpointClient = RendererShutdownCheckpointService & {
  awaitPending(): Promise<ShutdownCheckpointResult>
}

type WindowCheckpointEntry = {
  durable: Promise<ShutdownCheckpointResult>
  settled: boolean
  ok: boolean
}

function isShutdownCheckpointResult(value: unknown): value is ShutdownCheckpointResult {
  return (
    typeof value === 'object' && value !== null && 'ok' in value && typeof value.ok === 'boolean'
  )
}

/** Answers beforeunload sync staging immediately and forwards durability to the backend control lane. */
export function createBackendShutdownCheckpointService(
  backend: BackendRuntimeControlClient,
  deadlineMs = SHUTDOWN_CHECKPOINT_FLUSH_DEADLINE_MS
): BackendShutdownCheckpointClient {
  const latestByWindow = new Map<string, WindowCheckpointEntry>()
  return {
    stage(
      capture: RendererShutdownCapture,
      senderWindowKey?: string,
      writer?: WindowWriteAttribution
    ) {
      const windowKey = senderWindowKey ?? writer?.windowKey ?? MAIN_WINDOW_KEY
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
          BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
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
      const entry: WindowCheckpointEntry = {
        durable: Promise.resolve({ ok: false }),
        settled: false,
        ok: false
      }
      const durable = Promise.race([rpc, timeout])
        .then((result): ShutdownCheckpointResult => {
          entry.settled = true
          entry.ok = result.ok
          if (result.ok && latestByWindow.get(windowKey) === entry) {
            latestByWindow.delete(windowKey)
          }
          return result
        })
        .finally(() => {
          if (timer) {
            clearTimeout(timer)
          }
        })
      entry.durable = durable
      latestByWindow.set(windowKey, entry)
      return { staged: { ok: true }, durable }
    },
    async awaitPending(): Promise<ShutdownCheckpointResult> {
      for (;;) {
        const pending = [...latestByWindow.values()].filter((entry) => !entry.settled)
        if (pending.length === 0) {
          break
        }
        await Promise.allSettled(pending.map((entry) => entry.durable))
      }
      for (const entry of latestByWindow.values()) {
        if (!entry.ok) {
          return { ok: false }
        }
      }
      return { ok: true }
    }
  }
}

/** Drains backend shutdown checkpoints at quit and logs failures or timeouts before stopping backend. */
export async function drainBackendShutdownCheckpoint(
  awaitPending: (() => Promise<ShutdownCheckpointResult>) | null,
  deadlineMs: number
): Promise<void> {
  if (!awaitPending) {
    return
  }
  const result = await settleWithinMs(awaitPending(), deadlineMs)
  if (result.outcome === 'timed-out') {
    console.error(
      '[quit] Timed out waiting for backend shutdown checkpoint before stopping backend'
    )
    return
  }
  if (result.outcome === 'failed') {
    console.error('[quit] Failed waiting for backend shutdown checkpoint:', result.error)
    return
  }
  if (!result.value.ok) {
    console.error('[quit] Backend shutdown checkpoint failed to persist renderer state')
  }
}
