import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  type PtyMainDeliveryDiagnostics,
  type PtyPerPtyDeliveryDiagnostics,
  redactPtyIdForDiagnostics
} from '#shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import {
  getHiddenRendererPtyDeliveryDebug,
  getHiddenRendererPtyIds,
  isHiddenRendererPty
} from '../../../pty/delivery/pty-hidden-delivery-gate'
import {
  lastPowerResumeAtMs,
  lastPowerSuspendAtMs,
  mainDeliveryBreadcrumbs,
  type PtyRendererDeliveryDebugSnapshot
} from '../../../pty/delivery/debug'
import { activeRendererPtys, visibleRendererPtys } from '../../../pty/delivery/visibility-state'
import { DELIVERY_DIAGNOSTICS_MAX_PTYS } from '../../../pty/delivery/constants'
import type { PtyIpcSession } from '../session'
import { pendingPtyDataLength } from '../../../pty/delivery/pending-pty-chunks'

export function buildMainDeliveryDiagnostics(session: PtyIpcSession): PtyMainDeliveryDiagnostics {
  const now = Date.now()
  // Include PTYs gated before their first byte even when send accounting never started.
  const ids = new Set<string>([
    ...session.pendingData.keys(),
    ...getHiddenRendererPtyIds(),
    ...visibleRendererPtys,
    ...activeRendererPtys
  ])
  session.ptyWindowHolders.forEachSlot((slot) => {
    for (const id of slot.deliveryAccountingByPty.keys()) {
      ids.add(id)
    }
  })
  const perPty: PtyPerPtyDeliveryDiagnostics[] = []
  for (const id of ids) {
    const accounting = session.ptyWindowHolders.resolveSlot(id)?.deliveryAccountingByPty.get(id)
    perPty.push({
      id: redactPtyIdForDiagnostics(id),
      sentChars: accounting?.sentChars ?? 0,
      ackedChars: accounting?.ackedChars ?? 0,
      inFlightChars: accounting ? accounting.sentChars - accounting.ackedChars : 0,
      pendingChars: (() => {
        const entry = session.pendingData.get(id)
        return entry ? pendingPtyDataLength(entry) : 0
      })(),
      hidden: isHiddenRendererPty(id),
      visible: visibleRendererPtys.has(id),
      active: activeRendererPtys.has(id),
      msSinceLastSend: accounting ? now - accounting.lastSendAtMs : null,
      msSinceLastAck: accounting?.lastAckAtMs == null ? null : now - accounting.lastAckAtMs
    })
  }
  perPty.sort((a, b) => b.inFlightChars + b.pendingChars - (a.inFlightChars + a.pendingChars))
  const mainWindow = session.ptyWindowHolders.getDefaultWindow()
  return {
    appVersion: getAppEnvironment().getVersion(),
    mainUptimeMs: Math.round(process.uptime() * 1000),
    windowFocused: mainWindow ? mainWindow.isFocused() : null,
    windowVisible: mainWindow ? mainWindow.isVisible() : null,
    windowMinimized: mainWindow ? mainWindow.isMinimized() : null,
    msSinceLastPowerSuspend: lastPowerSuspendAtMs === null ? null : now - lastPowerSuspendAtMs,
    msSinceLastPowerResume: lastPowerResumeAtMs === null ? null : now - lastPowerResumeAtMs,
    perPty: perPty.slice(0, DELIVERY_DIAGNOSTICS_MAX_PTYS),
    breadcrumbs: mainDeliveryBreadcrumbs.snapshot()
  }
}

export function readCurrentPtyRendererDeliveryDebugSnapshot(
  session: PtyIpcSession
): PtyRendererDeliveryDebugSnapshot {
  let pendingChars = 0
  let maxPendingCharsByPty = 0
  for (const pending of session.pendingData.values()) {
    const chars = pendingPtyDataLength(pending)
    pendingChars += chars
    maxPendingCharsByPty = Math.max(maxPendingCharsByPty, chars)
  }
  const hiddenDeliveryDebug = getHiddenRendererPtyDeliveryDebug()
  let rendererInFlightPtyCount = 0
  let maxRendererInFlightCharsByPty = 0
  session.ptyWindowHolders.forEachSlot((slot) => {
    for (const accounting of slot.deliveryAccountingByPty.values()) {
      const inFlight = accounting.sentChars - accounting.ackedChars
      if (inFlight > 0) {
        rendererInFlightPtyCount++
      }
      maxRendererInFlightCharsByPty = Math.max(maxRendererInFlightCharsByPty, inFlight)
    }
  })
  // Hidden gating on a renderer-reported visible pane indicates starvation.
  let hiddenDeliveryGatedVisiblePtyCount = 0
  for (const id of visibleRendererPtys) {
    if (isHiddenRendererPty(id)) {
      hiddenDeliveryGatedVisiblePtyCount++
    }
  }
  let hiddenDeliveryGatedActivePtyCount = 0
  for (const id of activeRendererPtys) {
    if (isHiddenRendererPty(id)) {
      hiddenDeliveryGatedActivePtyCount++
    }
  }
  return {
    pendingPtyCount: session.pendingData.size,
    pendingChars,
    maxPendingCharsByPty,
    rendererInFlightPtyCount,
    rendererInFlightChars: session.rendererInFlightTotalChars,
    maxRendererInFlightCharsByPty,
    activeRendererPtyCount: activeRendererPtys.size,
    flushScheduled: session.flushTimer !== null,
    peakPendingChars: session.peakPendingChars,
    peakMaxPendingCharsByPty: session.peakMaxPendingCharsByPty,
    peakRendererInFlightChars: session.peakRendererInFlightChars,
    peakMaxRendererInFlightCharsByPty: session.peakMaxRendererInFlightCharsByPty,
    ackGatedFlushSkipCount: session.ackGatedFlushSkipCount,
    ...hiddenDeliveryDebug,
    hiddenDeliveryGatedVisiblePtyCount,
    hiddenDeliveryGatedActivePtyCount,
    pendingDroppedChars: session.pendingDroppedChars,
    diagnostics: buildMainDeliveryDiagnostics(session),
    rendererLifecycleResetCount: session.rendererLifecycleResetCount,
    lastLifecycleResetClearedChars: session.lastLifecycleResetClearedChars,
    rendererPtyDispatcherReady: session.ptyWindowHolders.isDefaultOrAnyWindowReady(),
    rendererDispatcherReadyForcedCount: session.rendererDispatcherReadyForcedCount
  }
}

export function seedPtyRendererDeliveryPeaksFromCurrentState(session: PtyIpcSession): void {
  let pendingChars = 0
  let maxPendingCharsByPty = 0
  for (const pending of session.pendingData.values()) {
    const chars = pendingPtyDataLength(pending)
    pendingChars += chars
    maxPendingCharsByPty = Math.max(maxPendingCharsByPty, chars)
  }
  session.peakPendingChars = pendingChars
  session.peakMaxPendingCharsByPty = maxPendingCharsByPty
  session.peakRendererInFlightChars = session.rendererInFlightTotalChars
  let maxRendererInFlightCharsByPty = 0
  session.ptyWindowHolders.forEachSlot((slot) => {
    for (const accounting of slot.deliveryAccountingByPty.values()) {
      maxRendererInFlightCharsByPty = Math.max(
        maxRendererInFlightCharsByPty,
        accounting.sentChars - accounting.ackedChars
      )
    }
  })
  session.peakMaxRendererInFlightCharsByPty = maxRendererInFlightCharsByPty
}

export function warnIfDroppingHiddenBytesForVisiblePty(
  session: PtyIpcSession,
  id: string,
  droppedChars: number
): void {
  if (!visibleRendererPtys.has(id) && !activeRendererPtys.has(id)) {
    return
  }
  // Record even rate-limited warnings in freeze reports; the ring coalesces repeats.
  mainDeliveryBreadcrumbs.record('hidden-drop-visible', {
    id: redactPtyIdForDiagnostics(id),
    droppedChars
  })
  const now = Date.now()
  if (now - session.lastHiddenDropContradictionWarnAtMs < 60_000) {
    return
  }
  session.lastHiddenDropContradictionWarnAtMs = now
  console.warn('[pty] hidden-delivery gate is dropping bytes for a visible/active pty', {
    id: redactPtyIdForDiagnostics(id),
    droppedChars,
    visible: visibleRendererPtys.has(id),
    active: activeRendererPtys.has(id),
    ...readCurrentPtyRendererDeliveryDebugSnapshot(session)
  })
}
