import { e2eConfig } from '@/app-shell/startup/e2e-config'
import { deliverTerminalDataWithDeferredCredit } from '@/lib/pane-manager/terminal-output/terminal-delivery-credit'

type E2eTerminalPtyAckGateSnapshot = {
  gatedPtyCount: number
  heldAckCount: number
  heldAckChars: number
}

type E2eTerminalPtyAckGateApi = {
  hold: (ptyIds: string[]) => void
  release: () => void
  snapshot: () => E2eTerminalPtyAckGateSnapshot
}

type E2eTerminalPtyAckGateWindow = Window & {
  __terminalPtyAckGate?: E2eTerminalPtyAckGateApi
}

const e2eTerminalAckGatePtyIds = new Set<string>()
const e2eTerminalAckGateHeldChars = new Map<string, number>()
// Cumulative processed-character ACKs recover lost messages; clear on PTY exit/reload to align reused IDs with main’s fresh totals.
const processedPtyCharTotals = new Map<string, number>()
// Coalesce bursty per-chunk ACKs within the same tick without stalling main's flow control.
const PTY_ACK_IMMEDIATE_FLUSH_CHARS = 32 * 1024
const pendingPtyAckChars = new Map<string, number>()
let ptyAckFlushScheduled = false

function flushPtyAck(ptyId: string): void {
  const chars = pendingPtyAckChars.get(ptyId)
  if (!chars) {
    return
  }
  pendingPtyAckChars.delete(ptyId)
  const processedChars = (processedPtyCharTotals.get(ptyId) ?? 0) + chars
  processedPtyCharTotals.set(ptyId, processedChars)
  // Keep per-chunk deltas for older main during mixed-version hot reload.
  window.api.pty.ackData?.(ptyId, chars, processedChars)
}

function flushAllPendingPtyAcks(): void {
  ptyAckFlushScheduled = false
  if (pendingPtyAckChars.size === 0) {
    return
  }
  const entries = Array.from(pendingPtyAckChars.entries())
  pendingPtyAckChars.clear()
  for (const [ptyId, chars] of entries) {
    const processedChars = (processedPtyCharTotals.get(ptyId) ?? 0) + chars
    processedPtyCharTotals.set(ptyId, processedChars)
    window.api.pty.ackData?.(ptyId, chars, processedChars)
  }
}

function sendPtyAck(ptyId: string, chars: number): void {
  const next = (pendingPtyAckChars.get(ptyId) ?? 0) + chars
  pendingPtyAckChars.set(ptyId, next)
  if (next >= PTY_ACK_IMMEDIATE_FLUSH_CHARS) {
    flushPtyAck(ptyId)
    return
  }
  if (!ptyAckFlushScheduled) {
    ptyAckFlushScheduled = true
    queueMicrotask(flushAllPendingPtyAcks)
  }
}

function releaseE2eTerminalAckGate(): void {
  const held = Array.from(e2eTerminalAckGateHeldChars.entries())
  e2eTerminalAckGatePtyIds.clear()
  e2eTerminalAckGateHeldChars.clear()
  for (const [ptyId, chars] of held) {
    sendPtyAck(ptyId, chars)
  }
  flushAllPendingPtyAcks()
}

export function exposeE2eTerminalPtyAckGate(): void {
  if (!e2eConfig.exposeStore || typeof window === 'undefined') {
    return
  }
  // E2E pressure holds ACKs without changing production behavior or discarding output.
  const target = window as E2eTerminalPtyAckGateWindow
  target.__terminalPtyAckGate ??= {
    hold: (ptyIds) => {
      releaseE2eTerminalAckGate()
      for (const ptyId of ptyIds) {
        e2eTerminalAckGatePtyIds.add(ptyId)
      }
    },
    release: releaseE2eTerminalAckGate,
    snapshot: () => {
      let heldAckChars = 0
      for (const chars of e2eTerminalAckGateHeldChars.values()) {
        heldAckChars += chars
      }
      return {
        gatedPtyCount: e2eTerminalAckGatePtyIds.size,
        heldAckCount: e2eTerminalAckGateHeldChars.size,
        heldAckChars
      }
    }
  }
}

export function ackPtyData(ptyId: string, chars: number): void {
  // Withhold cumulative credit too so resync cannot bypass simulated backpressure.
  if (e2eTerminalAckGatePtyIds.has(ptyId)) {
    e2eTerminalAckGateHeldChars.set(ptyId, (e2eTerminalAckGateHeldChars.get(ptyId) ?? 0) + chars)
    return
  }
  sendPtyAck(ptyId, chars)
}

// Credit at scheduler consumption, not receipt: early ACKs hide xterm backlog from main’s flow control and cause output drops.

/** Claimed credit fires on scheduler write/discard; unclaimed credit fires at handler return so dropped chunks cannot strand main’s in-flight debt. */
export function deliverPtyDataWithDeferredAck(
  ptyId: string,
  chars: number,
  deliver: () => void
): void {
  deliverTerminalDataWithDeferredCredit(() => ackPtyData(ptyId, chars), deliver)
}

export function getProcessedPtyCharTotals(): Record<string, number> {
  flushAllPendingPtyAcks()
  return Object.fromEntries(processedPtyCharTotals)
}

export function clearProcessedPtyCharTotal(ptyId: string): void {
  pendingPtyAckChars.delete(ptyId)
  processedPtyCharTotals.delete(ptyId)
}
