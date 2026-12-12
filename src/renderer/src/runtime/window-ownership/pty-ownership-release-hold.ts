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
const pendingAckResolvers = new Map<string, (accepted: boolean) => void>()
let postReplyDrainHandler: PostReplyDrainHandler | null = null
let nextHeldAckSeq = 0

function snapshotSegments(segments: readonly BufferedHeldSegment[]): HeldPtyInputSegment[] {
  return segments.map((segment) =>
    segment.ackId !== undefined
      ? { data: segment.data, inputKind: segment.inputKind, ackId: segment.ackId }
      : { data: segment.data, inputKind: segment.inputKind }
  )
}

function settleSegmentAcks(segments: readonly BufferedHeldSegment[], accepted: boolean): void {
  for (const segment of segments) {
    if (segment.ackId !== undefined) {
      settleOwnershipHeldInputAck(segment.ackId, accepted)
    }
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

/** Register the IPC sender used to flush keys typed between ownership:released and detach/move (R1). */
export function setOwnershipReleasePostReplyDrain(handler: PostReplyDrainHandler | null): void {
  postReplyDrainHandler = handler
}

/** True while `ptyId` is holding input during an active ownership release. */
export function isOwnershipReleaseHeld(ptyId: string): boolean {
  return heldByPtyId.has(ptyId)
}

/** Stop forwarding pty:write for panes moving out of this window, queueing typed keys instead (§4.2). */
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

/** Release the hold after an aborted transfer and replay any remaining buffered segments locally in order. */
export function abortOwnershipReleaseHold(
  transferId: string,
  replay: (ptyId: string, segment: HeldPtyInputSegment) => boolean | Promise<boolean> | void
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
    if (entry.segments.length === 0) {
      continue
    }
    const segments = snapshotSegments(entry.segments)
    const runReplay = (segment: HeldPtyInputSegment): boolean | Promise<boolean> | void =>
      replay(ptyId, segment)
    const finishReplay = (segment: HeldPtyInputSegment, outcome: boolean | void): void => {
      if (segment.ackId !== undefined) {
        settleOwnershipHeldInputAck(segment.ackId, outcome === true)
      }
    }
    const drainAsync = async (
      firstPending: Promise<boolean>,
      firstSegment: HeldPtyInputSegment,
      nextIndex: number
    ): Promise<void> => {
      try {
        finishReplay(firstSegment, await firstPending)
      } catch {
        finishReplay(firstSegment, false)
      }
      for (let index = nextIndex; index < segments.length; index += 1) {
        const segment = segments[index]
        try {
          finishReplay(segment, await runReplay(segment))
        } catch {
          finishReplay(segment, false)
        }
      }
    }
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]
      let result: boolean | Promise<boolean> | void
      try {
        result = runReplay(segment)
      } catch {
        finishReplay(segment, false)
        continue
      }
      if (result instanceof Promise) {
        void drainAsync(result, segment, index + 1)
        break
      }
      finishReplay(segment, result)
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

/** Write with acceptance to PTY IPC; while held during a release, settle only after real delivery. */
export function writeAcceptedPtyOrHoldDuringRelease(
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind
): Promise<boolean> {
  const entry = heldByPtyId.get(ptyId)
  if (!entry) {
    return window.api.pty.writeAccepted(ptyId, data, inputKind)
  }
  if (data.length === 0) {
    return Promise.resolve(true)
  }
  const ackId = `held-${++nextHeldAckSeq}`
  return new Promise<boolean>((resolve) => {
    pendingAckResolvers.set(ackId, resolve)
    entry.segments.push({ data, inputKind, ackId })
  })
}

/** Clear hold state once the PTY detaches or exits; optionally drain keys typed after reply (R1). */
export function clearOwnershipReleaseHoldForPty(
  ptyId: string,
  options?: { readonly drainRemaining?: boolean }
): void {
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
  if (entry.segments.length === 0) {
    return
  }
  if (options?.drainRemaining && postReplyDrainHandler) {
    postReplyDrainHandler(entry.transferId, { [ptyId]: snapshotSegments(entry.segments) })
  } else {
    settleSegmentAcks(entry.segments, false)
  }
}

/** Clear holds recorded for moved workspaces without relying on the renderer tab store (R1). */
export function clearOwnershipReleaseHoldsForWorkspaces(
  workspaceKeys: ReadonlySet<string>,
  options?: { readonly drainRemaining?: boolean }
): void {
  if (workspaceKeys.size === 0 || heldByPtyId.size === 0) {
    return
  }
  const matched: { ptyId: string; entry: ActiveHoldEntry }[] = []
  for (const [ptyId, entry] of heldByPtyId) {
    if (entry.workspaceKey !== undefined && workspaceKeys.has(entry.workspaceKey)) {
      matched.push({ ptyId, entry })
    }
  }
  if (matched.length === 0) {
    return
  }
  const drainedByTransfer = new Map<string, Record<string, HeldPtyInputSegment[]>>()
  for (const { ptyId, entry } of matched) {
    heldByPtyId.delete(ptyId)
    const set = ptyIdsByTransferId.get(entry.transferId)
    set?.delete(ptyId)
    if (set && set.size === 0) {
      ptyIdsByTransferId.delete(entry.transferId)
    }
    if (entry.segments.length === 0) {
      continue
    }
    if (options?.drainRemaining && postReplyDrainHandler) {
      let bucket = drainedByTransfer.get(entry.transferId)
      if (!bucket) {
        bucket = {}
        drainedByTransfer.set(entry.transferId, bucket)
      }
      bucket[ptyId] = snapshotSegments(entry.segments)
    } else {
      settleSegmentAcks(entry.segments, false)
    }
  }
  for (const [transferId, heldInput] of drainedByTransfer) {
    postReplyDrainHandler?.(transferId, heldInput)
  }
}
