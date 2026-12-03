import type { TerminalInputKind } from '../../../../../shared/terminal/input/terminal-input-kind'

type ActiveHoldEntry = {
  readonly transferId: string
  buffer: string
}

const heldByPtyId = new Map<string, ActiveHoldEntry>()
const ptyIdsByTransferId = new Map<string, Set<string>>()

/** Stop forwarding pty:write for panes moving out of this window, queueing typed keys instead (§4.2). */
export function beginOwnershipReleaseHold(transferId: string, ptyIds: Iterable<string>): void {
  const tracked = new Set<string>()
  for (const ptyId of ptyIds) {
    if (!ptyId) {
      continue
    }
    const existing = heldByPtyId.get(ptyId)
    if (existing && existing.transferId !== transferId) {
      ptyIdsByTransferId.get(existing.transferId)?.delete(ptyId)
    }
    heldByPtyId.set(ptyId, {
      transferId,
      buffer: existing?.buffer ?? ''
    })
    tracked.add(ptyId)
  }
  if (tracked.size > 0) {
    ptyIdsByTransferId.set(transferId, tracked)
  }
}

/** O(1) fast path: returns true and queues `data` only while `ptyId` is mid-release. */
export function captureOwnershipHeldInput(ptyId: string, data: string): boolean {
  const entry = heldByPtyId.get(ptyId)
  if (!entry) {
    return false
  }
  if (data.length > 0) {
    entry.buffer += data
  }
  return true
}

/** Drain buffered keys to include in ownership:released; keeps the hold until pty:detached or abort. */
export function takeOwnershipHeldInput(transferId: string): Record<string, string> {
  const heldInput: Record<string, string> = {}
  const ptyIds = ptyIdsByTransferId.get(transferId)
  if (!ptyIds) {
    return heldInput
  }
  for (const ptyId of ptyIds) {
    const entry = heldByPtyId.get(ptyId)
    if (entry && entry.transferId === transferId && entry.buffer.length > 0) {
      heldInput[ptyId] = entry.buffer
      entry.buffer = ''
    }
  }
  return heldInput
}

/** Release the hold after an aborted transfer and replay any remaining buffered keys locally. */
export function abortOwnershipReleaseHold(
  transferId: string,
  replay: (ptyId: string, data: string) => void
): void {
  const ptyIds = ptyIdsByTransferId.get(transferId)
  if (!ptyIds) {
    return
  }
  ptyIdsByTransferId.delete(transferId)
  for (const ptyId of ptyIds) {
    const entry = heldByPtyId.get(ptyId)
    if (!entry || entry.transferId !== transferId) {
      continue
    }
    heldByPtyId.delete(ptyId)
    if (entry.buffer.length > 0) {
      replay(ptyId, entry.buffer)
    }
  }
}

/** Write to PTY IPC unless held during an ownership release. */
export function writePtyOrHoldDuringRelease(
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind
): void {
  if (captureOwnershipHeldInput(ptyId, data)) {
    return
  }
  window.api.pty.write(ptyId, data, inputKind)
}

/** Write with acceptance to PTY IPC unless held during an ownership release. */
export function writeAcceptedPtyOrHoldDuringRelease(
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind
): Promise<boolean> {
  if (captureOwnershipHeldInput(ptyId, data)) {
    return Promise.resolve(true)
  }
  return window.api.pty.writeAccepted(ptyId, data, inputKind)
}

/** Clear hold state once the PTY detaches or exits. */
export function clearOwnershipReleaseHoldForPty(ptyId: string): void {
  const entry = heldByPtyId.get(ptyId)
  if (!entry) {
    return
  }
  heldByPtyId.delete(ptyId)
  const set = ptyIdsByTransferId.get(entry.transferId)
  set?.delete(ptyId)
  if (set && set.size === 0) {
    ptyIdsByTransferId.delete(entry.transferId)
  }
}
