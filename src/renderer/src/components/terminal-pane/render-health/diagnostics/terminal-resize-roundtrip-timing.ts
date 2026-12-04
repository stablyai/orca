import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { redactPtyIdForDiagnostics } from '../../../../../../shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import {
  type PtyResizeAckPayload,
  TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS,
  type TerminalResizeRoundTripTrigger,
  roundDiagnosticDurationMs
} from '../../../../../../shared/terminal/pty/diagnostics/pty-resize-roundtrip-diagnostics'
import { recordTerminalFreezeBreadcrumb } from './terminal-freeze-breadcrumbs'

const ARM_WINDOW_MS = 5_000
const PENDING_ACK_TTL_MS = 10_000
// Covers a hidden-to-visible redraw nudge + restore pair (or fit + reassertion) per terminal.
const MAX_TRACES_PER_TRANSITION = 2
const MAX_TRACKED_TERMINALS = 32
const MAX_PENDING_ACKS = 32

type ArmedResizeWindow = {
  trigger: TerminalResizeRoundTripTrigger
  remaining: number
  expiresAt: number
}

type PendingResizeAck = {
  ptyId: string
  sentAt: number
  expiresAt: number
}

const armedByPty = new Map<string, ArmedResizeWindow>()
const pendingAcks = new Map<number, PendingResizeAck>()
// Reload-unique base prevents delayed acks from a prior renderer from colliding with fresh traces.
let nextTraceId = (Math.floor(Math.random() * 1_000_000) + 1) * 1_000

function pruneExpiredArmed(now: number): void {
  for (const [ptyId, entry] of armedByPty) {
    if (entry.expiresAt <= now) {
      armedByPty.delete(ptyId)
    }
  }
}

function pruneExpiredPendingAcks(now: number): void {
  for (const [traceId, entry] of pendingAcks) {
    if (entry.expiresAt <= now) {
      pendingAcks.delete(traceId)
    }
  }
}

export function armTerminalResizeRoundTripForPty(
  ptyId: string | null | undefined,
  trigger: TerminalResizeRoundTripTrigger,
  now = performance.now()
): void {
  if (!ptyId || isRemoteRuntimePtyId(ptyId)) {
    return
  }
  if (armedByPty.size > 0) {
    pruneExpiredArmed(now)
  }
  // Overlapping wake/reveal signals share the active budget instead of resetting remaining traces.
  const existing = armedByPty.get(ptyId)
  if (existing && existing.expiresAt > now) {
    return
  }
  armedByPty.delete(ptyId)
  while (armedByPty.size >= MAX_TRACKED_TERMINALS) {
    const oldestKey = armedByPty.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    armedByPty.delete(oldestKey)
  }
  armedByPty.set(ptyId, {
    trigger,
    remaining: MAX_TRACES_PER_TRANSITION,
    expiresAt: now + ARM_WINDOW_MS
  })
}

export function armTerminalResizeRoundTripForTransports(
  transports: ReadonlyMap<number, { getPtyId: () => string | null }> | null | undefined,
  trigger: TerminalResizeRoundTripTrigger,
  now = performance.now()
): void {
  if (!transports || transports.size === 0) {
    return
  }
  for (const transport of transports.values()) {
    armTerminalResizeRoundTripForPty(transport.getPtyId(), trigger, now)
  }
}

export function beginTerminalResizeRoundTrip(
  ptyId: string,
  cols: number,
  rows: number,
  now?: number
): number | undefined {
  // Steady-state fast path: zero map lookups, clock reads, or allocations when unarmed.
  if (armedByPty.size === 0) {
    return undefined
  }
  const armed = armedByPty.get(ptyId)
  if (!armed) {
    return undefined
  }
  const timestamp = now ?? performance.now()
  if (armed.expiresAt <= timestamp) {
    armedByPty.delete(ptyId)
    return undefined
  }
  if (armed.remaining <= 0) {
    return undefined
  }
  // Keep the exhausted entry until expiresAt (or a genuine hide) so overlapping wake signals cannot refill the budget.
  armed.remaining -= 1
  const traceId = nextTraceId++
  if (pendingAcks.size > 0) {
    pruneExpiredPendingAcks(timestamp)
  }
  while (pendingAcks.size >= MAX_PENDING_ACKS) {
    const oldestTraceId = pendingAcks.keys().next().value
    if (oldestTraceId === undefined) {
      break
    }
    pendingAcks.delete(oldestTraceId)
  }
  pendingAcks.set(traceId, {
    ptyId,
    sentAt: timestamp,
    expiresAt: timestamp + PENDING_ACK_TTL_MS
  })
  recordTerminalFreezeBreadcrumb(TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.sent, {
    id: redactPtyIdForDiagnostics(ptyId),
    traceId,
    cols,
    rows,
    trigger: armed.trigger
  })
  return traceId
}

export function recordTerminalResizeRoundTripAckReceived(
  payload: PtyResizeAckPayload,
  now = performance.now()
): void {
  if (typeof payload.traceId !== 'number' || !Number.isSafeInteger(payload.traceId)) {
    return
  }
  const pending = pendingAcks.get(payload.traceId)
  if (!pending || pending.ptyId !== payload.id) {
    if (pendingAcks.size > 0) {
      pruneExpiredPendingAcks(now)
    }
    return
  }
  pendingAcks.delete(payload.traceId)
  if (pendingAcks.size > 0) {
    pruneExpiredPendingAcks(now)
  }
  const roundTripMs = roundDiagnosticDurationMs(now - pending.sentAt)
  recordTerminalFreezeBreadcrumb(TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.ackReceived, {
    id: redactPtyIdForDiagnostics(payload.id),
    traceId: payload.traceId,
    applied: payload.applied,
    roundTripMs,
    ...(payload.via ? { via: payload.via } : {}),
    ...(typeof payload.applyMs === 'number'
      ? { applyMs: roundDiagnosticDurationMs(payload.applyMs) }
      : {}),
    ...(typeof payload.daemonApplyMs === 'number'
      ? { daemonApplyMs: roundDiagnosticDurationMs(payload.daemonApplyMs) }
      : {}),
    ...(typeof payload.mainDurationMs === 'number'
      ? { mainDurationMs: roundDiagnosticDurationMs(payload.mainDurationMs) }
      : {}),
    ...(payload.reason ? { reason: payload.reason } : {})
  })
}

export function dispatchIpcPtyResize(
  ptyId: string,
  cols: number,
  rows: number,
  claim?: boolean
): void {
  const traceId =
    typeof window.api.pty.onResizeAck === 'function'
      ? beginTerminalResizeRoundTrip(ptyId, cols, rows)
      : undefined
  if (traceId === undefined) {
    window.api.pty.resize(ptyId, cols, rows)
  } else {
    window.api.pty.resize(ptyId, cols, rows, traceId)
  }
  if (claim) {
    window.api.pty.claimViewport(ptyId, cols, rows)
  }
}

export function clearTerminalResizeRoundTripWindowForTransports(
  transports: ReadonlyMap<number, { getPtyId: () => string | null }> | null | undefined
): void {
  if (!transports || transports.size === 0 || armedByPty.size === 0) {
    return
  }
  for (const transport of transports.values()) {
    const ptyId = transport.getPtyId()
    if (ptyId) {
      armedByPty.delete(ptyId)
    }
  }
}

export function clearTerminalResizeRoundTripForPty(ptyId: string | null | undefined): void {
  if (!ptyId) {
    return
  }
  armedByPty.delete(ptyId)
  for (const [traceId, entry] of pendingAcks) {
    if (entry.ptyId === ptyId) {
      pendingAcks.delete(traceId)
    }
  }
}

export function getTerminalResizeRoundTripStateCountsForTests(): {
  armedCount: number
  pendingAckCount: number
} {
  return {
    armedCount: armedByPty.size,
    pendingAckCount: pendingAcks.size
  }
}

export function resetTerminalResizeRoundTripTimingForTests(): void {
  armedByPty.clear()
  pendingAcks.clear()
  nextTraceId = 1
}
