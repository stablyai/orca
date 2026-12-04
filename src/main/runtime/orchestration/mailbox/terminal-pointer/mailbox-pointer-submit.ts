import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  MAILBOX_POINTER_ENTER_ATTEMPTED,
  MAILBOX_POINTER_WRITE_ATTEMPTED
} from '../../db/messages/mailbox-pointer-enter-state'
import {
  isMailboxTerminalTakingInput,
  type OrchestrationMailboxOwner,
  type OrchestrationMailboxTerminal
} from '../routing/mailbox-owner'
import type {
  OrchestrationMailboxDeliveryFlight,
  OrchestrationMailboxPointerState
} from './mailbox-pointer-state'
import type { WriteSettlement } from '../../../../../shared/terminal/pty/lifecycle/pty-write-settlement'

/** How a typed notice's Enter is confirmed; see armMailNoticeSubmitCheck. */
export type OrchestrationPointerSubmitCheck = {
  armSubmitCheck: (
    handle: string,
    ptyId: string,
    pointer: string,
    isCurrent: () => boolean
  ) => (() => Promise<boolean>) | null
  /** The notice still waits in the terminal's prompt after its Enters: tell its coordinator. */
  reportHeldNotice: (terminal: OrchestrationMailboxTerminal, messageIds: readonly string[]) => void
}

type PointerSubmitDependencies = {
  mailboxOwner: OrchestrationMailboxOwner
  state: OrchestrationMailboxPointerState
  getDb: () => OrchestrationDb | null
  resolveSubmitTarget: (ptyId: string) => OrchestrationMailboxPointerSubmitTarget | null
  isLeafPtyProvenAbsent: (ptyId: string) => Promise<boolean>
  isPtyAwaitingUserInput: (ptyId: string) => boolean
  preparePtyScreenBeforeEnter?: (ptyId: string) => Promise<void>
  isPtyBlockedBeforeEnter?: (ptyId: string) => boolean
  armDeliveryRecheck?: (ptyId: string) => void
  writePty: (ptyId: string, data: string) => WriteSettlement | Promise<WriteSettlement>
  settle: (ptyId: string, flight: OrchestrationMailboxDeliveryFlight) => void
  redrive: (mailboxHandle: string, force?: boolean) => void
} & OrchestrationPointerSubmitCheck

export type OrchestrationMailboxPointerSubmitTarget = {
  terminal: OrchestrationMailboxTerminal
  processIncarnation: string
}

export function submitOrchestrationMailboxPointer(
  deps: PointerSubmitDependencies,
  input: {
    mailboxHandle: string
    messages: readonly { id: string; type: string }[]
    newestSequence: number
    pointer: string
    ptyId: string
    flight: OrchestrationMailboxDeliveryFlight
    expectedTarget: OrchestrationMailboxPointerSubmitTarget
  }
): void {
  let clearAndRedrive = false
  let redriveClearedPointer = true
  let submitted = false
  let releaseWithoutRedrive = false
  let finalizeReservation = true
  let preserveAmbiguousDelivery = false
  let deferredUntilIdle = false
  let expectedPhase = MAILBOX_POINTER_WRITE_ATTEMPTED
  const messageIds = input.messages.map((message) => message.id)
  const reservationTarget = {
    ptyId: input.ptyId,
    processIncarnation: input.expectedTarget.processIncarnation
  }
  void deps
    .isLeafPtyProvenAbsent(input.ptyId)
    .then(async (absent) => {
      if (absent) {
        clearAndRedrive = true
        return
      }
      if (!deps.state.isCurrentFlight(input.ptyId, input.flight)) {
        finalizeReservation = false
        return
      }
      if (deps.preparePtyScreenBeforeEnter) {
        await deps.preparePtyScreenBeforeEnter(input.ptyId)
        if (!deps.state.isCurrentFlight(input.ptyId, input.flight)) {
          finalizeReservation = false
          return
        }
      }
      const target = deps.resolveSubmitTarget(input.ptyId)
      const terminal =
        target?.terminal.handle === input.expectedTarget.terminal.handle &&
        target.processIncarnation === input.expectedTarget.processIncarnation
          ? target.terminal
          : null
      const sameMailbox =
        terminal && deps.mailboxOwner.resolve(terminal, input.mailboxHandle) === input.mailboxHandle
      const queueSafe = !!terminal && isMailboxTerminalTakingInput(terminal)
      const blockedBeforeEnter = deps.isPtyBlockedBeforeEnter
        ? deps.isPtyBlockedBeforeEnter(input.ptyId)
        : deps.isPtyAwaitingUserInput(input.ptyId)
      if (!terminal || !sameMailbox) {
        clearAndRedrive = true
      } else if (
        (terminal.lastAgentStatusObservedLive && terminal.lastAgentStatus === null) ||
        blockedBeforeEnter
      ) {
        // A neutral title can outlive the foreground check, and an open dialog (or unreadable agy
        // screen) would take the Enter as its answer; no Enter has been attempted yet.
        deps.state.deferFlightUntilIdle(input.ptyId)
        input.flight.submitEnter = () => submitOrchestrationMailboxPointer(deps, input)
        deferredUntilIdle = true
        deps.armDeliveryRecheck?.(input.ptyId)
      } else if (!queueSafe) {
        releaseWithoutRedrive = true
      } else {
        preserveAmbiguousDelivery = true
        const db = deps.getDb()
        if (db?.markMailboxPointerEnterAttempted(messageIds, reservationTarget)) {
          expectedPhase = MAILBOX_POINTER_ENTER_ATTEMPTED
        } else if (db?.areUnreadMessages(input.mailboxHandle, messageIds) !== false) {
          // Unread mail lost its claim to an earlier Enter or a release; read mail still gets its Enter.
          return
        }
        const confirmSubmit = deps.armSubmitCheck(
          terminal.handle,
          input.ptyId,
          input.pointer,
          () =>
            deps.state.isCurrentFlight(input.ptyId, input.flight) &&
            deps.resolveSubmitTarget(input.ptyId)?.processIncarnation ===
              input.expectedTarget.processIncarnation
        )
        const enterSettlement = await deps.writePty(input.ptyId, '\r')
        submitted = enterSettlement.outcome === 'accepted'
        if (!deps.state.isCurrentFlight(input.ptyId, input.flight)) {
          finalizeReservation = false
          return
        }
        // Unverifiable Enter stays attempted: neither delivery nor safe resend is proven.
        if (enterSettlement.outcome === 'refused') {
          releaseWithoutRedrive = true
        }
        if (submitted && confirmSubmit) {
          const held = await confirmSubmit()
          if (!deps.state.isCurrentFlight(input.ptyId, input.flight)) {
            finalizeReservation = false
            return
          }
          if (held) {
            // Left in the prompt: no redrive types another notice over it.
            releaseWithoutRedrive = true
            deps.reportHeldNotice(terminal, messageIds)
          }
        }
      }
    })
    .catch(() => {
      if (!preserveAmbiguousDelivery) {
        clearAndRedrive = true
        redriveClearedPointer = false
      }
    })
    .finally(() => {
      if (deferredUntilIdle) {
        return
      }
      let released = false
      let rollbackPersisted = true
      if (finalizeReservation) {
        if (clearAndRedrive) {
          try {
            deps.getDb()?.releaseMailboxPointerEnter(messageIds, reservationTarget, [expectedPhase])
          } catch {
            // Runtime teardown can close the DB while this delayed submit is settling.
            rollbackPersisted = false
          }
        } else if (submitted || releaseWithoutRedrive) {
          try {
            // Submitted, or left in the same terminal with no redrive: that terminal took it.
            deps
              .getDb()
              ?.settleMailboxPointerEnter(messageIds, reservationTarget, [expectedPhase], {
                kind: 'terminal',
                handle: input.expectedTarget.terminal.handle
              })
          } catch {
            // A surviving pending row is revalidated against live agent state after restart.
          }
        }
        released =
          submitted || clearAndRedrive || releaseWithoutRedrive
            ? deps.state.clearWatermark(
                input.mailboxHandle,
                input.newestSequence,
                input.ptyId,
                input.flight
              )
            : deps.state.deactivateWatermark(
                input.mailboxHandle,
                input.newestSequence,
                input.ptyId,
                input.flight
              )
      }
      deps.settle(input.ptyId, input.flight)
      if (
        released &&
        rollbackPersisted &&
        !releaseWithoutRedrive &&
        (!clearAndRedrive || redriveClearedPointer)
      ) {
        deps.redrive(input.mailboxHandle, clearAndRedrive)
      }
    })
}
