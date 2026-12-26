import { isTerminalInputKind } from '../../../shared/terminal/input/terminal-input-kind'
import {
  OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL,
  type HeldPtyInputSegment,
  type OwnershipReleaseResponse
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  settleHeldPtyInput,
  type MainHeldPtyInputSegment
} from '../../ipc/pty/delivery/pty-window-holder-bridge'
import type { MainOwnershipReleaseResponse } from '../../runtime/window-ownership/window-ownership-ports'
import { isPlainRecord } from '../../../shared/validation/plain-record'

function createHeldInputSettler(
  sender: Electron.WebContents,
  ackId: string
): (accepted: boolean) => void {
  let settled = false
  return (accepted) => {
    if (settled) {
      return
    }
    settled = true
    if (!sender.isDestroyed()) {
      try {
        sender.send(OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL, { ackId, accepted })
      } catch {
        // A disposing window cannot receive settlement.
      }
    }
  }
}

function parseSerializableHeldInputSegments(rawEntry: unknown): HeldPtyInputSegment[] {
  if (typeof rawEntry === 'string') {
    return rawEntry.length > 0 ? [{ data: rawEntry, inputKind: 'driving' }] : []
  }
  if (!Array.isArray(rawEntry)) {
    return []
  }
  const segments: HeldPtyInputSegment[] = []
  for (const item of rawEntry) {
    if (!isPlainRecord(item)) {
      continue
    }
    const { data, inputKind, ackId } = item
    if (typeof data !== 'string' || data.length === 0 || !isTerminalInputKind(inputKind)) {
      continue
    }
    if (typeof ackId === 'string' && ackId.length > 0) {
      segments.push({ data, inputKind, ackId })
    } else {
      segments.push({ data, inputKind })
    }
  }
  return segments
}

export function parseSerializableOwnershipReleaseResponse(
  raw: unknown
): OwnershipReleaseResponse | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const transferId = raw.transferId
  if (typeof transferId !== 'string' || transferId.length === 0) {
    return null
  }
  const heldInput: Record<string, HeldPtyInputSegment[]> = {}
  const rawHeldInput = raw.heldInput
  if (isPlainRecord(rawHeldInput)) {
    for (const [ptyId, rawEntry] of Object.entries(rawHeldInput)) {
      const segments = parseSerializableHeldInputSegments(rawEntry)
      if (segments.length > 0) {
        heldInput[ptyId] = segments
      }
    }
  }
  const flushIncomplete = raw.flushIncomplete === true
  return {
    transferId,
    heldInput,
    ...(flushIncomplete ? { flushIncomplete: true } : {})
  }
}

export function parseOwnershipReleaseResponse(
  raw: unknown,
  sender: Electron.WebContents
): MainOwnershipReleaseResponse | null {
  const parsed = parseSerializableOwnershipReleaseResponse(raw)
  if (!parsed) {
    return null
  }
  const heldInput: Record<string, MainHeldPtyInputSegment[]> = {}
  for (const [ptyId, segments] of Object.entries(parsed.heldInput)) {
    heldInput[ptyId] = segments.map((segment) =>
      segment.ackId
        ? { ...segment, onSettled: createHeldInputSettler(sender, segment.ackId) }
        : segment
    )
  }
  return {
    transferId: parsed.transferId,
    heldInput,
    ...(parsed.flushIncomplete ? { flushIncomplete: true } : {})
  }
}

export function settleAllHeldInput(
  heldInput: Readonly<Record<string, readonly MainHeldPtyInputSegment[]>>,
  accepted: boolean
): void {
  for (const segments of Object.values(heldInput)) {
    settleHeldPtyInput(segments, accepted)
  }
}

export function serializeHeldInputSegments(
  segs: readonly MainHeldPtyInputSegment[]
): HeldPtyInputSegment[] {
  return segs.map(({ data, inputKind, ackId }) =>
    ackId !== undefined ? { data, inputKind, ackId } : { data, inputKind }
  )
}

export function serializeOwnershipReleaseResponse(
  res: MainOwnershipReleaseResponse
): OwnershipReleaseResponse {
  const pairs = Object.entries(res.heldInput).map(([id, segs]) => [
    id,
    serializeHeldInputSegments(segs)
  ])
  return {
    transferId: res.transferId,
    heldInput: Object.fromEntries(pairs),
    ...(res.flushIncomplete ? { flushIncomplete: true } : {})
  }
}

/** Ends a pending window-release wait as soon as `signal` aborts and rejects late held input. */
export function awaitReleaseUntilCancelled(
  pending: Promise<MainOwnershipReleaseResponse | null>,
  signal: AbortSignal | undefined,
  onCancelled: () => void
): Promise<MainOwnershipReleaseResponse | null> {
  if (!signal) {
    return pending
  }
  return new Promise((resolve) => {
    let aborted = false
    const onAbort = (): void => {
      if (aborted) {
        return
      }
      aborted = true
      onCancelled()
      resolve(null)
    }
    if (signal.aborted) {
      onAbort()
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }
    void pending.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        if (aborted) {
          if (value) {
            settleAllHeldInput(value.heldInput, false)
          }
          return
        }
        resolve(value)
      },
      () => {
        signal.removeEventListener('abort', onAbort)
        if (!aborted) {
          resolve(null)
        }
      }
    )
  })
}
