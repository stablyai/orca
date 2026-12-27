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
// Coalesce multi-chunk drain bursts within one microtask turn into a single IPC per PTY.
const ACK_COALESCE_FLUSH_CHARS = 32 * 1024
const pendingAckDeltas = new Map<string, number>()
let backendGeneration = 0
let ackFlushScheduled = false

function flushPtyAck(ptyId: string): void {
  const delta = pendingAckDeltas.get(ptyId)
  if (!delta) {
    return
  }
  pendingAckDeltas.delete(ptyId)
  const processedChars = processedPtyCharTotals.get(ptyId)
  if (processedChars === undefined) {
    return
  }
  // Keep per-chunk deltas for older main during mixed-version hot reload.
  window.api.pty.ackData?.(ptyId, delta, processedChars)
}

function flushPendingPtyAcks(): void {
  ackFlushScheduled = false
  if (pendingAckDeltas.size === 0) {
    return
  }
  for (const [ptyId, delta] of pendingAckDeltas) {
    const processedChars = processedPtyCharTotals.get(ptyId)
    if (processedChars !== undefined) {
      window.api.pty.ackData?.(ptyId, delta, processedChars)
    }
  }
  pendingAckDeltas.clear()
}

function sendPtyAck(ptyId: string, chars: number): void {
  const processedChars = (processedPtyCharTotals.get(ptyId) ?? 0) + chars
  processedPtyCharTotals.set(ptyId, processedChars)
  const nextDelta = (pendingAckDeltas.get(ptyId) ?? 0) + chars
  pendingAckDeltas.set(ptyId, nextDelta)
  if (nextDelta >= ACK_COALESCE_FLUSH_CHARS) {
    flushPtyAck(ptyId)
    return
  }
  if (!ackFlushScheduled) {
    ackFlushScheduled = true
    queueMicrotask(flushPendingPtyAcks)
  }
}

function releaseE2eTerminalAckGate(): void {
  const held = Array.from(e2eTerminalAckGateHeldChars.entries())
  e2eTerminalAckGatePtyIds.clear()
  e2eTerminalAckGateHeldChars.clear()
  for (const [ptyId, chars] of held) {
    sendPtyAck(ptyId, chars)
  }
  flushPendingPtyAcks()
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
  const generation = backendGeneration
  deliverTerminalDataWithDeferredCredit(() => {
    if (generation === backendGeneration) {
      ackPtyData(ptyId, chars)
    }
  }, deliver)
}

export function getProcessedPtyCharTotals(): Record<string, number> {
  return Object.fromEntries(processedPtyCharTotals)
}

export function clearProcessedPtyCharTotal(ptyId: string): void {
  pendingAckDeltas.delete(ptyId)
  processedPtyCharTotals.delete(ptyId)
}

export function resetProcessedPtyCharTotals(): void {
  backendGeneration++
  processedPtyCharTotals.clear()
  pendingAckDeltas.clear()
  e2eTerminalAckGateHeldChars.clear()
}
