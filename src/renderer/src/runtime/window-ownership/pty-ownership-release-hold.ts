import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'
import type { HeldPtyInputSegment } from '../../../../shared/window-ownership/window-ownership-contracts'

type BufferedHeldSegment = {
  data: string
  inputKind: TerminalInputKind
  ackId?: string
}

type ActiveHoldEntry = {
  readonly transferId: string
  readonly workspaceKey?: string
  segments: BufferedHeldSegment[]
}

type PostReplyDrainHandler = (
  transferId: string,
  heldInput: Record<string, readonly HeldPtyInputSegment[]>
) => void

const heldByPtyId = new Map<string, ActiveHoldEntry>()
const ptyIdsByTransferId = new Map<string, Set<string>>()
const detachedFromWindowPtys = new Set<string>()
const pendingAckResolvers = new Map<string, (accepted: boolean) => void>()
let postReplyDrainHandler: PostReplyDrainHandler | null = null
let nextHeldAckSeq = 0

const toHeldSegment = (segment: BufferedHeldSegment): HeldPtyInputSegment =>
  segment.ackId !== undefined
    ? { data: segment.data, inputKind: segment.inputKind, ackId: segment.ackId }
    : { data: segment.data, inputKind: segment.inputKind }

const snapshotSegments = (segments: readonly BufferedHeldSegment[]): HeldPtyInputSegment[] =>
  segments.map(toHeldSegment)

function settleSegmentAcks(segments: readonly BufferedHeldSegment[], accepted: boolean): void {
  for (const segment of segments) {
    if (segment.ackId !== undefined) {
      settleOwnershipHeldInputAck(segment.ackId, accepted)
    }
  }
}

function deleteHoldEntry(ptyId: string, entry: ActiveHoldEntry): void {
  if (heldByPtyId.get(ptyId) !== entry) {
    return
  }
  heldByPtyId.delete(ptyId)
  const set = ptyIdsByTransferId.get(entry.transferId)
  set?.delete(ptyId)
  if (set && set.size === 0) {
    ptyIdsByTransferId.delete(entry.transferId)
  }
}

/** Resolve a pending accepted held-input write once main (or local replay) reports its real result. */
export function settleOwnershipHeldInputAck(ackId: string, accepted: boolean): void {
  const resolve = pendingAckResolvers.get(ackId)
  if (!resolve) {
    return
  }
  pendingAckResolvers.delete(ackId)
  resolve(accepted)
}

/** Resolve any remaining pending accepted held-input writes as refused on listener teardown. */
export function clearPendingOwnershipHeldInputAcks(): void {
  const pending = [...pendingAckResolvers.values()]
  pendingAckResolvers.clear()
  for (const resolve of pending) {
    resolve(false)
  }
}

export const markPtyDetachedFromWindow = (ptyId: string): void => {
  if (ptyId) {
    detachedFromWindowPtys.add(ptyId)
  }
}
export const clearPtyDetachedFromWindow = (ptyId: string): void => {
  detachedFromWindowPtys.delete(ptyId)
}
export const isPtyDetachedFromWindow = (ptyId: string): boolean => detachedFromWindowPtys.has(ptyId)
/** Register the IPC sender used to flush keys typed between ownership:released and detach/move. */
export const setOwnershipReleasePostReplyDrain = (handler: PostReplyDrainHandler | null): void => {
  postReplyDrainHandler = handler
}
/** True while `ptyId` is holding input during an active ownership release. */
export const isOwnershipReleaseHeld = (ptyId: string): boolean => heldByPtyId.has(ptyId)

/** Stop forwarding pty:write for panes moving out of this window, queueing typed keys instead. */
export function beginOwnershipReleaseHold(
  transferId: string,
  ptyIds: Iterable<string>,
  workspaceByPtyId?: ReadonlyMap<string, string>
): void {
  const tracked = new Set<string>()
  for (const ptyId of ptyIds) {
    if (!ptyId) {
      continue
    }
    detachedFromWindowPtys.delete(ptyId)
    const existing = heldByPtyId.get(ptyId)
    if (existing && existing.transferId !== transferId) {
      ptyIdsByTransferId.get(existing.transferId)?.delete(ptyId)
    }
    heldByPtyId.set(ptyId, {
      transferId,
      workspaceKey: workspaceByPtyId?.get(ptyId) ?? existing?.workspaceKey,
      segments: existing?.segments ?? []
    })
    tracked.add(ptyId)
  }
  if (tracked.size > 0) {
    ptyIdsByTransferId.set(transferId, tracked)
  }
}

/** O(1) fast path: returns true and queues `data` with its `inputKind` only while `ptyId` is mid-release. */
export function captureOwnershipHeldInput(
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind
): boolean {
  const entry = heldByPtyId.get(ptyId)
  if (!entry) {
    return false
  }
  if (data.length > 0) {
    const last = entry.segments.at(-1)
    if (last && last.ackId === undefined && last.inputKind === inputKind) {
      last.data += data
    } else {
      entry.segments.push({ data, inputKind })
    }
  }
  return true
}

/** Drain buffered segments to include in ownership:released; keeps the hold until pty:detached or abort. */
export function takeOwnershipHeldInput(transferId: string): Record<string, HeldPtyInputSegment[]> {
  const heldInput: Record<string, HeldPtyInputSegment[]> = {}
  const ptyIds = ptyIdsByTransferId.get(transferId)
  if (!ptyIds) {
    return heldInput
  }
  for (const ptyId of ptyIds) {
    const entry = heldByPtyId.get(ptyId)
    if (entry && entry.transferId === transferId && entry.segments.length > 0) {
      heldInput[ptyId] = snapshotSegments(entry.segments)
      entry.segments = []
    }
  }
  return heldInput
}

/** Replay buffered segments in order after an aborted transfer, keeping the hold until replay finishes. */
export function abortOwnershipReleaseHold(
  transferId: string,
  replay: (ptyId: string, segment: HeldPtyInputSegment) => boolean | Promise<boolean> | void
): void {
  const ptyIds = ptyIdsByTransferId.get(transferId)
  if (!ptyIds) {
    return
  }
  const finishReplay = (segment: HeldPtyInputSegment, outcome: boolean | void): void => {
    if (segment.ackId !== undefined) {
      settleOwnershipHeldInputAck(segment.ackId, outcome === true)
    }
  }
  for (const ptyId of Array.from(ptyIds)) {
    const entry = heldByPtyId.get(ptyId)
    if (!entry || entry.transferId !== transferId) {
      continue
    }
    const drainAsync = async (
      firstPending: Promise<boolean>,
      firstSegment: HeldPtyInputSegment
    ): Promise<void> => {
      try {
        finishReplay(firstSegment, await firstPending)
      } catch {
        finishReplay(firstSegment, false)
      }
      while (heldByPtyId.get(ptyId) === entry && entry.segments.length > 0) {
        const segment = toHeldSegment(entry.segments.shift()!)
        try {
          finishReplay(segment, await replay(ptyId, segment))
        } catch {
          finishReplay(segment, false)
        }
      }
      deleteHoldEntry(ptyId, entry)
    }
    let wentAsync = false
    while (heldByPtyId.get(ptyId) === entry && entry.segments.length > 0) {
      const segment = toHeldSegment(entry.segments.shift()!)
      let result: boolean | Promise<boolean> | void
      try {
        result = replay(ptyId, segment)
      } catch {
        finishReplay(segment, false)
        continue
      }
      if (result instanceof Promise) {
        wentAsync = true
        void drainAsync(result, segment)
        break
      }
      finishReplay(segment, result)
    }
    if (!wentAsync) {
      deleteHoldEntry(ptyId, entry)
    }
  }
}

/** Write to PTY IPC unless held during an ownership release. */
export function writePtyOrHoldDuringRelease(
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind
): void {
  if (captureOwnershipHeldInput(ptyId, data, inputKind)) {
    return
  }
  window.api.pty.write(ptyId, data, inputKind)
}

function queueAcceptedHeldSegment(
  entry: ActiveHoldEntry,
  data: string,
  inputKind: TerminalInputKind
): Promise<boolean> {
  if (data.length === 0) {
    return Promise.resolve(true)
  }
  const ackId = `held-${++nextHeldAckSeq}`
  return new Promise<boolean>((resolve) => {
    pendingAckResolvers.set(ackId, resolve)
    entry.segments.push({ data, inputKind, ackId })
  })
}

/** Write with acceptance to PTY IPC; while held during a release, settle only after real delivery. */
export function writeAcceptedPtyOrHoldDuringRelease(
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind
): Promise<boolean> {
  const entry = heldByPtyId.get(ptyId)
  if (entry) {
    return queueAcceptedHeldSegment(entry, data, inputKind)
  }
  return isPtyDetachedFromWindow(ptyId)
    ? Promise.resolve(false)
    : (window.api.pty.writePaneAccepted ?? window.api.pty.writeAccepted)(ptyId, data, inputKind)
}

/** Queue every chunk of an accepted multi-chunk transaction synchronously while held so detach cannot split it. */
export function writeAcceptedPtyBatchOrHoldDuringRelease(
  ptyId: string,
  chunks: readonly string[],
  inputKind: TerminalInputKind
): Promise<boolean> {
  const entry = heldByPtyId.get(ptyId)
  if (entry) {
    return Promise.all(
      chunks.map((chunk) => queueAcceptedHeldSegment(entry, chunk, inputKind))
    ).then((results) => results.every(Boolean))
  }
  return (async () => {
    for (const chunk of chunks) {
      if (
        isPtyDetachedFromWindow(ptyId) ||
        !(await (window.api.pty.writePaneAccepted ?? window.api.pty.writeAccepted)(
          ptyId,
          chunk,
          inputKind
        ))
      ) {
        return false
      }
    }
    return true
  })()
}

/** Clear hold state once the PTY detaches or exits; optionally drain keys typed after reply. */
export function clearOwnershipReleaseHoldForPty(
  ptyId: string,
  options?: { readonly drainRemaining?: boolean }
): void {
  const entry = heldByPtyId.get(ptyId)
  if (!entry) {
    return
  }
  deleteHoldEntry(ptyId, entry)
  if (entry.segments.length === 0) {
    return
  }
  if (options?.drainRemaining && postReplyDrainHandler) {
    postReplyDrainHandler(entry.transferId, { [ptyId]: snapshotSegments(entry.segments) })
  } else {
    settleSegmentAcks(entry.segments, false)
  }
}

/** Clear holds recorded for moved workspaces without relying on the renderer tab store. */
export function clearOwnershipReleaseHoldsForWorkspaces(
  workspaceKeys: ReadonlySet<string>,
  options?: { readonly drainRemaining?: boolean }
): void {
  if (workspaceKeys.size === 0 || heldByPtyId.size === 0) {
    return
  }
  const drainedByTransfer = new Map<string, Record<string, HeldPtyInputSegment[]>>()
  for (const [ptyId, entry] of Array.from(heldByPtyId)) {
    if (entry.workspaceKey === undefined || !workspaceKeys.has(entry.workspaceKey)) {
      continue
    }
    deleteHoldEntry(ptyId, entry)
    if (entry.segments.length === 0) {
      continue
    }
    if (options?.drainRemaining && postReplyDrainHandler) {
      const bucket = drainedByTransfer.get(entry.transferId) ?? {}
      bucket[ptyId] = snapshotSegments(entry.segments)
      drainedByTransfer.set(entry.transferId, bucket)
    } else {
      settleSegmentAcks(entry.segments, false)
    }
  }
  for (const [transferId, heldInput] of drainedByTransfer) {
    postReplyDrainHandler?.(transferId, heldInput)
  }
}
