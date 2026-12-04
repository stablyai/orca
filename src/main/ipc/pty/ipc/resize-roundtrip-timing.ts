import { performance } from 'node:perf_hooks'
import type { IpcMainEvent } from 'electron'
import { redactPtyIdForDiagnostics } from '../../../../shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import {
  type PtyResizeAckPayload,
  TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS,
  roundDiagnosticDurationMs
} from '../../../../shared/terminal/pty/diagnostics/pty-resize-roundtrip-diagnostics'
import { mainDeliveryBreadcrumbs } from '../delivery/debug'
import { invalidateHiddenRendererPtyTail } from '../delivery/hidden-transition'
import { ptySizes } from '../delivery/visibility-state'
import { tryGetProviderForPty } from '../provider/registry'
import type { PtyIpcSession } from '../session'

export function parsePtyResizeTraceId(traceId: unknown): number | undefined {
  return typeof traceId === 'number' && Number.isSafeInteger(traceId) && traceId > 0
    ? traceId
    : undefined
}

export function handleTimedPtyResize(
  session: PtyIpcSession,
  event: IpcMainEvent | undefined,
  id: string,
  cols: number,
  rows: number,
  traceId: number
): void {
  const { runtime } = session
  const receivedAt = performance.now()
  const redactedId = redactPtyIdForDiagnostics(id)
  mainDeliveryBreadcrumbs.record(TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.received, {
    id: redactedId,
    traceId,
    cols,
    rows
  })

  const sendResizeAck = (payload: PtyResizeAckPayload): void => {
    const sender = event?.sender
    if (!sender || sender.isDestroyed()) {
      return
    }
    mainDeliveryBreadcrumbs.record(TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.ackSent, {
      id: redactedId,
      traceId,
      applied: payload.applied,
      mainDurationMs:
        payload.mainDurationMs ?? roundDiagnosticDurationMs(performance.now() - receivedAt),
      ...(payload.via ? { via: payload.via } : {}),
      ...(payload.reason ? { reason: payload.reason } : {})
    })
    try {
      sender.send('pty:resizeAck', payload)
    } catch {
      // Disposed frames can throw synchronously on push IPC.
    }
  }

  const recordAppliedFailure = (via: 'daemon' | 'local', applyStartedAt: number): void => {
    const applyMs = roundDiagnosticDurationMs(performance.now() - applyStartedAt)
    mainDeliveryBreadcrumbs.record(TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.applied, {
      id: redactedId,
      traceId,
      applied: false,
      via,
      applyMs,
      reason: 'provider-error'
    })
    sendResizeAck({
      id,
      traceId,
      applied: false,
      via,
      applyMs,
      mainDurationMs: roundDiagnosticDurationMs(performance.now() - receivedAt),
      reason: 'provider-error'
    })
  }

  if (runtime?.isResizeSuppressed()) {
    sendResizeAck({
      id,
      traceId,
      applied: false,
      mainDurationMs: roundDiagnosticDurationMs(performance.now() - receivedAt),
      reason: 'suppressed'
    })
    return
  }
  const mobileOwnsResize = runtime?.getDriver(id).kind === 'mobile'
  const remoteDesktopOwnsResize = runtime?.isRemoteDesktopResizeDriven?.(id) === true
  if (mobileOwnsResize || remoteDesktopOwnsResize) {
    if (remoteDesktopOwnsResize) {
      runtime?.recordRemoteDesktopHostReclaimTarget(id, cols, rows)
    }
    sendResizeAck({
      id,
      traceId,
      applied: false,
      mainDurationMs: roundDiagnosticDurationMs(performance.now() - receivedAt),
      reason: mobileOwnsResize ? 'mobile-owner' : 'remote-desktop-owner'
    })
    return
  }
  const provider = tryGetProviderForPty(id)
  if (!provider) {
    sendResizeAck({
      id,
      traceId,
      applied: false,
      mainDurationMs: roundDiagnosticDurationMs(performance.now() - receivedAt),
      reason: 'no-provider'
    })
    return
  }

  const previousSize = ptySizes.get(id)
  const applyStartedAt = performance.now()
  const commitResizeSideEffects = (): void => {
    ptySizes.set(id, { cols, rows })
    if (previousSize && (previousSize.cols !== cols || previousSize.rows !== rows)) {
      invalidateHiddenRendererPtyTail(session, id)
    }
    runtime?.onExternalPtyResize(id, cols, rows)
  }

  if (typeof provider.resizeWithAck === 'function') {
    let resizePromise: ReturnType<NonNullable<typeof provider.resizeWithAck>>
    try {
      resizePromise = provider.resizeWithAck(id, cols, rows)
    } catch {
      recordAppliedFailure('daemon', applyStartedAt)
      return
    }
    commitResizeSideEffects()
    void resizePromise.then(
      (result) => {
        const applyMs = roundDiagnosticDurationMs(performance.now() - applyStartedAt)
        const daemonApplyMs =
          typeof result.daemonApplyMs === 'number'
            ? roundDiagnosticDurationMs(result.daemonApplyMs)
            : undefined
        mainDeliveryBreadcrumbs.record(TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.applied, {
          id: redactedId,
          traceId,
          applied: true,
          via: result.via,
          applyMs,
          ...(daemonApplyMs !== undefined ? { daemonApplyMs } : {})
        })
        sendResizeAck({
          id,
          traceId,
          applied: true,
          via: result.via,
          applyMs,
          ...(typeof result.daemonReceivedAtMs === 'number'
            ? { daemonReceivedAtMs: result.daemonReceivedAtMs }
            : {}),
          ...(daemonApplyMs !== undefined ? { daemonApplyMs } : {}),
          mainDurationMs: roundDiagnosticDurationMs(performance.now() - receivedAt)
        })
      },
      () => {
        recordAppliedFailure('daemon', applyStartedAt)
      }
    )
    return
  }

  try {
    provider.resize(id, cols, rows)
  } catch {
    recordAppliedFailure('local', applyStartedAt)
    return
  }
  const applyMs = roundDiagnosticDurationMs(performance.now() - applyStartedAt)
  commitResizeSideEffects()
  mainDeliveryBreadcrumbs.record(TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.applied, {
    id: redactedId,
    traceId,
    applied: true,
    via: 'local',
    applyMs
  })
  sendResizeAck({
    id,
    traceId,
    applied: true,
    via: 'local',
    applyMs,
    mainDurationMs: roundDiagnosticDurationMs(performance.now() - receivedAt)
  })
}
