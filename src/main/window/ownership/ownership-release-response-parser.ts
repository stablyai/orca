import { isTerminalInputKind } from '../../../shared/terminal/input/terminal-input-kind'
import { OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL } from '../../../shared/window-ownership/window-ownership-contracts'
import {
  settleHeldPtyInput,
  type MainHeldPtyInputSegment
} from '../../ipc/pty/delivery/pty-window-holder-bridge'
import type { MainOwnershipReleaseResponse } from '../../runtime/window-ownership/window-ownership-ports'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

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

function parseHeldInputSegments(
  rawEntry: unknown,
  sender: Electron.WebContents
): MainHeldPtyInputSegment[] {
  if (typeof rawEntry === 'string') {
    return rawEntry.length > 0 ? [{ data: rawEntry, inputKind: 'driving' }] : []
  }
  if (!Array.isArray(rawEntry)) {
    return []
  }
  const segments: MainHeldPtyInputSegment[] = []
  for (const item of rawEntry) {
    if (!isPlainObject(item)) {
      continue
    }
    const { data, inputKind, ackId } = item
    if (typeof data !== 'string' || data.length === 0 || !isTerminalInputKind(inputKind)) {
      continue
    }
    if (typeof ackId === 'string' && ackId.length > 0) {
      segments.push({
        data,
        inputKind,
        ackId,
        onSettled: createHeldInputSettler(sender, ackId)
      })
    } else {
      segments.push({ data, inputKind })
    }
  }
  return segments
}

export function parseOwnershipReleaseResponse(
  raw: unknown,
  sender: Electron.WebContents
): MainOwnershipReleaseResponse | null {
  if (!isPlainObject(raw)) {
    return null
  }
  const transferId = raw.transferId
  if (typeof transferId !== 'string' || transferId.length === 0) {
    return null
  }
  const heldInput: Record<string, MainHeldPtyInputSegment[]> = {}
  const rawHeldInput = raw.heldInput
  if (isPlainObject(rawHeldInput)) {
    for (const [ptyId, rawEntry] of Object.entries(rawHeldInput)) {
      const segments = parseHeldInputSegments(rawEntry, sender)
      if (segments.length > 0) {
        heldInput[ptyId] = segments
      }
    }
  }
  const flushIncomplete = raw.flushIncomplete === true
  return {
    transferId,
    heldInput,
    ...(flushIncomplete ? { flushIncomplete: true } : {}),
    ...(raw.unclaimedPanel === true ? { unclaimedPanel: true } : {})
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
