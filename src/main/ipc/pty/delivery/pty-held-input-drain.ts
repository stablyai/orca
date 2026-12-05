import { redactPtyIdForDiagnostics } from '../../../../shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import {
  isTerminalInputTooLarge,
  TERMINAL_INPUT_MAX_BYTES
} from '../../../../shared/terminal/input/terminal-input'
import { isTerminalInputPaused } from '../../../runtime/terminal/input/terminal-input-admission'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'
import type { PtyIpcSession } from '../session'
import { ptyOwnership } from '../provider/ownership-state'
import { tryGetProviderForPty } from '../provider/registry'
import {
  isPtyWindowSlotLive,
  type HeldInputRefusalReason,
  type HeldInputRefusedNotice,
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
    ...(error !== undefined
      ? { error: error instanceof Error ? error.message : String(error) }
      : {})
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
  heldInput: string,
  previousSlot: PtyWindowDeliverySlot | null,
  nextSlot: PtyWindowDeliverySlot | null,
  onHeldInputRefused?: (notice: HeldInputRefusedNotice) => void
): void {
  const report = (error?: unknown): void =>
    reportHeldInputRefused(
      session,
      ptyId,
      heldInput,
      previousSlot,
      nextSlot,
      onHeldInputRefused,
      error
    )
  const runWrite = (): boolean | Promise<boolean> =>
    session.writePtyInput({ id: ptyId, data: heldInput, inputKind: 'driving' })
  const trackTail = (tail: Promise<void>): void => {
    session.pendingHeldInputWriteByPty.set(ptyId, tail)
    void tail.finally(() => {
      if (session.pendingHeldInputWriteByPty.get(ptyId) === tail) {
        session.pendingHeldInputWriteByPty.delete(ptyId)
      }
    })
  }

  // Small held input writes synchronously; large pastes chain asynchronously to preserve order.
  const priorTail = session.pendingHeldInputWriteByPty.get(ptyId)
  if (!priorTail) {
    let result: boolean | Promise<boolean>
    try {
      result = runWrite()
    } catch (error) {
      report(error)
      return
    }
    if (typeof result === 'boolean') {
      if (!result) {
        report()
      }
      return
    }
    trackTail(
      result.then(
        (accepted) => {
          if (!accepted) {
            report()
          }
        },
        (error) => report(error)
      )
    )
    return
  }

  trackTail(
    priorTail.then(async () => {
      try {
        if (!(await runWrite())) {
          report()
        }
      } catch (error) {
        report(error)
      }
    })
  )
}
