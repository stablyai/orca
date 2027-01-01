import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL
} from '#shared/backend/backend-control-lane'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { parseWindowViewRecord } from '#shared/workspace-layout/persistence/window-view-record'
import { holdsUnsavedText } from '#shared/workspace-session/repeated-editor-files'
import { SHUTDOWN_CHECKPOINT_FLUSH_DEADLINE_MS } from '../../core-desktop/renderer-shutdown-checkpoint-constants'
import type {
  RendererShutdownCapture,
  RendererShutdownCheckpointService,
  ShutdownCheckpointResult
} from '../../core-desktop/renderer-shutdown-checkpoint-service'
import type { WindowWriteAttribution } from '../../observability/window-write-attribution'
import { settleWithinMs } from '../../startup/quit/quit-teardown-deadline'
import { createBackendDesktopCoreCalls } from './backend-core-calls'
import type { BackendSupervisor } from '../../backend-desktop/backend-supervisor'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type BackendShutdownCheckpointClient = RendererShutdownCheckpointService & {
  awaitPending(): Promise<ShutdownCheckpointResult>
  onWindowClosed(windowKey: string): void
  trackedWindowCount(): number
}

type WindowCheckpointEntry = {
  settled: boolean
  ok: boolean
  closed: boolean
}

function isShutdownCheckpointResult(value: unknown): value is ShutdownCheckpointResult {
  return (
    typeof value === 'object' && value !== null && 'ok' in value && typeof value.ok === 'boolean'
  )
}

function captureHasUnsavedEditorText(capture: RendererShutdownCapture): boolean {
  return capture.sessions.some((entry) => {
    for (const files of Object.values(entry.state.openFilesByWorktree ?? {})) {
      if (files.some(holdsUnsavedText)) {
        return true
      }
    }
    const view = parseWindowViewRecord(entry.view)
    return Object.values(view?.editorDrafts ?? {}).some((drafts) =>
      Object.values(drafts).some(holdsUnsavedText)
    )
  })
}

/** Answers beforeunload sync staging immediately and forwards durability to the backend control lane. */
export function createBackendShutdownCheckpointService(
  backend: BackendRuntimeControlClient,
  deadlineMs = SHUTDOWN_CHECKPOINT_FLUSH_DEADLINE_MS,
  options?: {
    canSkipNeverReadyCheckpoint?: () => boolean
  }
): BackendShutdownCheckpointClient {
  const inFlight = new Set<Promise<ShutdownCheckpointResult>>()
  const latestByWindow = new Map<string, WindowCheckpointEntry>()
  let closedWindowFailed = false
  return {
    stage(
      capture: RendererShutdownCapture,
      senderWindowKey?: string,
      writer?: WindowWriteAttribution
    ) {
      if (
        options?.canSkipNeverReadyCheckpoint?.() &&
        !captureHasUnsavedEditorText(capture) &&
        inFlight.size === 0 &&
        latestByWindow.size === 0 &&
        !closedWindowFailed
      ) {
        return { staged: { ok: true }, durable: Promise.resolve({ ok: true }) }
      }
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
          controller.signal,
          { holdUntilBack: true }
        )
        .then((result): ShutdownCheckpointResult =>
          isShutdownCheckpointResult(result) ? result : { ok: false }
        )
        .catch((): ShutdownCheckpointResult => ({ ok: false }))
      const entry: WindowCheckpointEntry = {
        settled: false,
        ok: false,
        closed: false
      }
      latestByWindow.set(windowKey, entry)
      const durable = Promise.race([rpc, timeout])
        .then((result): ShutdownCheckpointResult => {
          entry.settled = true
          entry.ok = result.ok
          if (latestByWindow.get(windowKey) === entry) {
            if (result.ok) {
              latestByWindow.delete(windowKey)
            } else if (entry.closed) {
              closedWindowFailed = true
              latestByWindow.delete(windowKey)
            }
          }
          return result
        })
        .finally(() => {
          inFlight.delete(durable)
          if (timer) {
            clearTimeout(timer)
          }
        })
      inFlight.add(durable)
      return { staged: { ok: true }, durable }
    },
    onWindowClosed(windowKey: string): void {
      if (windowKey === MAIN_WINDOW_KEY) {
        return
      }
      const entry = latestByWindow.get(windowKey)
      if (!entry) {
        return
      }
      entry.closed = true
      if (entry.settled) {
        if (!entry.ok) {
          closedWindowFailed = true
        }
        latestByWindow.delete(windowKey)
      }
    },
    trackedWindowCount(): number {
      return latestByWindow.size
    },
    async awaitPending(): Promise<ShutdownCheckpointResult> {
      while (inFlight.size > 0) {
        await Promise.allSettled(inFlight)
      }
      if (closedWindowFailed) {
        return { ok: false }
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

export function flushBackendOnSessionEnd(backend: BackendSupervisor | null): void {
  if (backend?.getConnectionState().connected) {
    void createBackendDesktopCoreCalls(backend)
      .settleCloudSessions()
      .catch((error: unknown) => console.warn('[quit] Session end flush failed:', error))
  }
}

/** Drains backend shutdown checkpoints at quit and logs unconfirmed saves before stopping backend. */
export async function drainBackendShutdownCheckpoint(
  awaitPending: (() => Promise<ShutdownCheckpointResult>) | null,
  deadlineMs: number,
  backend?: Pick<
    BackendSupervisor,
    'getConnectionState' | 'callRuntimeControl' | 'readRuntimeControl'
  > | null
): Promise<void> {
  if (!awaitPending) {
    return
  }
  const [result, sessions] = await Promise.all([
    settleWithinMs(awaitPending(), deadlineMs),
    backend?.getConnectionState().connected
      ? settleWithinMs(createBackendDesktopCoreCalls(backend).settleCloudSessions(), deadlineMs)
      : undefined
  ])
  if (sessions && sessions.outcome !== 'settled') {
    console.warn('[quit] Account session drain:', sessions.outcome)
  }
  if (result.outcome === 'timed-out') {
    console.error(
      '[quit] Timed out waiting for backend shutdown checkpoint; save was not confirmed before the backend stopped'
    )
    return
  }
  if (result.outcome === 'failed') {
    console.error(
      '[quit] Backend shutdown checkpoint wait failed; save was not confirmed before the backend stopped:',
      result.error
    )
    return
  }
  if (!result.value.ok) {
    console.error('[quit] Backend shutdown checkpoint was not confirmed before the backend stopped')
  }
}
