import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { redactPtyIdForDiagnostics } from '../../../../shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import {
  isTerminalInputTooLarge,
  TERMINAL_INPUT_MAX_BYTES
} from '../../../../shared/terminal/input/terminal-input'
import { errorMessage } from '../../../../shared/errors/error-message'
import { isTerminalInputPaused } from '../../../runtime/terminal/input/terminal-input-admission'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'
import type { PtyIpcSession } from '../session'
import { ptyOwnership } from '../../../providers/pty/ownership-state'
import { tryGetProviderForPty } from '../../../providers/pty/registry'
import {
  isPtyWindowSlotLive,
  type HeldInputRefusalReason,
  type HeldInputRefusedNotice,
  type MainHeldPtyInputSegment,
  type PtyWindowDeliverySlot
} from './pty-window-holder'

function classifyHeldInputRefusal(
  session: PtyIpcSession,
  id: string,
  heldInput: string,
  error?: unknown
): HeldInputRefusalReason {
  if (error !== undefined) {
    return 'write_error'
  }
  if (!ptyOwnership.has(id) || !tryGetProviderForPty(id)) {
    return 'provider_unavailable'
  }
  if (session.runtime && isTerminalInputPaused(session.runtime, id, 'desktop')) {
    return 'input_paused'
  }
  if (heldInput.length > TERMINAL_INPUT_MAX_BYTES || isTerminalInputTooLarge(heldInput)) {
    return 'too_large'
  }
  return 'write_refused'
}

function reportHeldInputRefused(
  session: PtyIpcSession,
  id: string,
  heldInput: string,
  previousSlot: PtyWindowDeliverySlot | null,
  nextSlot: PtyWindowDeliverySlot | null,
  onHeldInputRefused?: (notice: HeldInputRefusedNotice) => void,
  error?: unknown
): void {
  const reason = classifyHeldInputRefusal(session, id, heldInput, error)
  const notice: HeldInputRefusedNotice = { id, chars: heldInput.length, reason }
  console.warn('[pty] held input write refused during window move', {
    id: redactPtyIdForDiagnostics(id),
    chars: notice.chars,
    reason,
    ...(error !== undefined ? { error: errorMessage(error) } : {})
  })
  const notifySlot = isPtyWindowSlotLive(previousSlot)
    ? previousSlot
    : isPtyWindowSlotLive(nextSlot)
      ? nextSlot
      : null
  if (notifySlot && windowHearsPty(id)) {
    try {
      notifySlot.webContents.send('pty:heldInputRefused', notice)
    } catch {
      // A disposing window cannot receive the refusal notice.
    }
  }
  onHeldInputRefused?.(notice)
}

export function writeHeldInputAfterMove(
  session: PtyIpcSession,
  ptyId: string,
  heldInput: readonly MainHeldPtyInputSegment[],
  previousSlot: PtyWindowDeliverySlot | null,
  nextSlot: PtyWindowDeliverySlot | null,
  onHeldInputRefused?: (notice: HeldInputRefusedNotice) => void
): void {
  if (heldInput.length === 0) {
    return
  }
  const writeSegment = (segment: MainHeldPtyInputSegment): boolean | Promise<boolean> => {
    const args = { id: ptyId, data: segment.data, inputKind: segment.inputKind }
    if (segment.ackId !== undefined && ptyOwnership.get(ptyId) === LOCAL_EXECUTION_HOST_ID) {
      return (session.writePtyInputAccepted ?? session.writePtyInput)(args)
    }
    return session.writePtyInput(args)
  }
  const finishSegment = (
    segment: MainHeldPtyInputSegment,
    accepted: boolean,
    error?: unknown
  ): void => {
    if (!accepted) {
      reportHeldInputRefused(
        session,
        ptyId,
        segment.data,
        previousSlot,
        nextSlot,
        onHeldInputRefused,
        error
      )
    }
    segment.onSettled?.(accepted)
  }
  const trackTail = (tail: Promise<void>): void => {
    session.pendingHeldInputWriteByPty.set(ptyId, tail)
    void tail.finally(() => {
      if (session.pendingHeldInputWriteByPty.get(ptyId) === tail) {
        session.pendingHeldInputWriteByPty.delete(ptyId)
      }
    })
  }
  const drainRemainingAsync = async (
    firstPending: Promise<boolean>,
    firstSegment: MainHeldPtyInputSegment,
    nextIndex: number
  ): Promise<void> => {
    try {
      finishSegment(firstSegment, await firstPending)
    } catch (error) {
      finishSegment(firstSegment, false, error)
    }
    for (let index = nextIndex; index < heldInput.length; index += 1) {
      const segment = heldInput[index]
      try {
        finishSegment(segment, await writeSegment(segment))
      } catch (error) {
        finishSegment(segment, false, error)
      }
    }
  }

  // Small held input writes synchronously; large pastes chain asynchronously to preserve order.
  const priorTail = session.pendingHeldInputWriteByPty.get(ptyId)
  if (!priorTail) {
    for (let index = 0; index < heldInput.length; index += 1) {
      const segment = heldInput[index]
      let result: boolean | Promise<boolean>
      try {
        result = writeSegment(segment)
      } catch (error) {
        finishSegment(segment, false, error)
        continue
      }
      if (typeof result === 'boolean') {
        finishSegment(segment, result)
        continue
      }
      trackTail(drainRemainingAsync(result, segment, index + 1))
      return
    }
    return
  }

  trackTail(
    priorTail.then(async () => {
      for (const segment of heldInput) {
        try {
          finishSegment(segment, await writeSegment(segment))
        } catch (error) {
          finishSegment(segment, false, error)
        }
      }
    })
  )
}
