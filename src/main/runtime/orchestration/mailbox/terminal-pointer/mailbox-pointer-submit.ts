import { AGENT_PROMPT_SUBMIT } from '#shared/agent-launch/startup/agent-prompt-injection'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { mailTakerKey, type MailTaker } from '../../db/messages/mail-taker'
import { noteQuestionEdge } from '../../db/messages/question-edges'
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
import type { OrchestrationMailboxPointerHolds } from './mailbox-pointer-holds'
import type { WriteSettlement } from '#shared/terminal/pty/lifecycle/pty-write-settlement'
import type { LaunchedAgentForeground } from '../../../terminal/wait/launched-agent-foreground-verdict'
import type { DeferredPointerComposerState } from '../../../terminal/input/agent-composer-draft-reader'

const MAX_UNREADABLE_DEFERRED_RESUMES = 15

/** How a typed notice's Enter is confirmed; see HeldAgentPromptRetries.armMailNoticeSubmitCheck. */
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
  holds: OrchestrationMailboxPointerHolds
  getRunningTurnStart: (ptyId: string) => number | null
  getDb: () => OrchestrationDb | null
  resolveSubmitTarget: (ptyId: string) => OrchestrationMailboxPointerSubmitTarget | null
  isLeafPtyProvenAbsent: (ptyId: string) => Promise<boolean>
  isPtyAwaitingUserInput: (ptyId: string) => boolean
  preparePtyScreenBeforeEnter?: (ptyId: string, options?: { deferred?: boolean }) => Promise<void>
  confirmForegroundBeforeEnter?: (ptyId: string) => Promise<LaunchedAgentForeground>
  isPtyBlockedBeforeEnter?: (ptyId: string) => boolean
  canResumeDeferredEnter?: (ptyId: string) => boolean
  readTypedInputRevision?: (ptyId: string) => number
  verifyDeferredPointerInComposer?: (ptyId: string, pointer: string) => DeferredPointerComposerState
  armDeliveryRecheck?: (ptyId: string) => void
  writePty: (ptyId: string, data: string) => WriteSettlement | Promise<WriteSettlement>
  readSubmitInput?: (ptyId: string) => Promise<string>
  settle: (
    ptyId: string,
    flight: OrchestrationMailboxDeliveryFlight,
    excludedMailbox?: string | null
  ) => void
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
    resumedFromDeferral?: boolean
    unreadableResumes?: number
  }
): void {
  let clearAndRedrive = false
  let redriveClearedPointer = true
  let submitted = false
  let releaseWithoutRedrive = false
  let finalizeReservation = true
  let preserveAmbiguousDelivery = false
  let deferredUntilIdle = false
  let queuedInTurn: number | null = null
  let enterTyped = false
  let expectedPhase = MAILBOX_POINTER_WRITE_ATTEMPTED
  const taker: MailTaker = { kind: 'terminal', handle: input.expectedTarget.terminal.handle }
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
        await deps.preparePtyScreenBeforeEnter(input.ptyId, {
          deferred: input.resumedFromDeferral === true
        })
        if (!deps.state.isCurrentFlight(input.ptyId, input.flight)) {
          finalizeReservation = false
          return
        }
      }
      const submitInput = (await deps.readSubmitInput?.(input.ptyId)) ?? AGENT_PROMPT_SUBMIT
      const foreground = (await deps.confirmForegroundBeforeEnter?.(input.ptyId)) ?? 'agent'
      if (!deps.state.isCurrentFlight(input.ptyId, input.flight)) {
        finalizeReservation = false
        return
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
      const typedSinceWrite =
        !input.resumedFromDeferral &&
        deps.readTypedInputRevision !== undefined &&
        input.flight.typedInputRevisionAtWrite !== undefined &&
        deps.readTypedInputRevision(input.ptyId) !== input.flight.typedInputRevisionAtWrite
      const blockedBeforeEnter =
        typedSinceWrite ||
        (input.resumedFromDeferral && deps.canResumeDeferredEnter
          ? !deps.canResumeDeferredEnter(input.ptyId)
          : deps.isPtyBlockedBeforeEnter
            ? deps.isPtyBlockedBeforeEnter(input.ptyId)
            : deps.isPtyAwaitingUserInput(input.ptyId))
      const deferEnter = (unreadableResumes = input.unreadableResumes ?? 0): void => {
        deps.state.deferFlightUntilIdle(input.ptyId)
        input.flight.submitEnter = () =>
          submitOrchestrationMailboxPointer(deps, {
            ...input,
            resumedFromDeferral: true,
            unreadableResumes
          })
        deferredUntilIdle = true
        deps.armDeliveryRecheck?.(input.ptyId)
      }
      const deferUnreadable = (): void => {
        const nextUnreadableResumes = (input.unreadableResumes ?? 0) + 1
        if (nextUnreadableResumes >= MAX_UNREADABLE_DEFERRED_RESUMES) {
          // Permanently wedged screen: release without Enter, stamp, or immediate busy-redrive.
          clearAndRedrive = true
          redriveClearedPointer = false
          return
        }
        deferEnter(nextUnreadableResumes)
      }
      if (!terminal || !sameMailbox) {
        clearAndRedrive = true
      } else if (foreground === 'shell') {
        // The agent left after its notice was typed: a shell would run it, so it stays unsent.
        clearAndRedrive = true
        redriveClearedPointer = false
      } else if (foreground === 'unknown') {
        deferUnreadable()
      } else if (
        (terminal.lastAgentStatusObservedLive && terminal.lastAgentStatus === null) ||
        blockedBeforeEnter
      ) {
        // A neutral title can outlive the foreground check, and an open dialog (or unreadable agy
        // screen) would take the Enter as its answer; no Enter has been attempted yet.
        deferEnter()
      } else if (!queueSafe) {
        releaseWithoutRedrive = true
      } else {
        if (input.resumedFromDeferral && deps.verifyDeferredPointerInComposer) {
          const composerState = deps.verifyDeferredPointerInComposer(input.ptyId, input.pointer)
          if (composerState === 'unreadable') {
            deferUnreadable()
            return
          }
          if (composerState === 'missing') {
            // Staged notice no longer owns the composer (cleared or replaced by a draft): release
            // without pressing Enter or stamping delivered_at so redrive handles admission safely.
            clearAndRedrive = true
            return
          }
        }
        preserveAmbiguousDelivery = true
        const db = deps.getDb()
        if (db?.mailboxPointers.markMailboxPointerEnterAttempted(messageIds, reservationTarget)) {
          expectedPhase = MAILBOX_POINTER_ENTER_ATTEMPTED
        } else if (db?.inbox.areUnreadMessages(input.mailboxHandle, messageIds) !== false) {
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
        queuedInTurn = deps.getRunningTurnStart(input.ptyId)
        // Before the Enter: a short turn can end before its submit check does.
        enterTyped = true
        noteQuestionEdge({ kind: 'submit', taker: mailTakerKey(taker), startsTurn: true })
        const enterSettlement = await deps.writePty(input.ptyId, submitInput)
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
      // A refused Enter, or one left in the prompt, starts no turn.
      const startsTurn = submitted && !releaseWithoutRedrive
      if (enterTyped && !(finalizeReservation && startsTurn)) {
        noteQuestionEdge({ kind: 'submit', taker: mailTakerKey(taker), startsTurn: false })
      }
      let released = false
      let rollbackPersisted = true
      if (finalizeReservation) {
        if (clearAndRedrive) {
          try {
            deps
              .getDb()
              ?.mailboxPointers.releaseMailboxPointerEnter(messageIds, reservationTarget, [
                expectedPhase
              ])
          } catch {
            // Runtime teardown can close the DB while this delayed submit is settling.
            rollbackPersisted = false
          }
        } else if (submitted || releaseWithoutRedrive) {
          try {
            // Submitted, or left in the same terminal with no redrive: that terminal took it.
            deps
              .getDb()
              ?.mailboxPointers.settleMailboxPointerEnter(
                messageIds,
                reservationTarget,
                [expectedPhase],
                { taker, inTurn: startsTurn }
              )
          } catch {
            // A surviving pending row is revalidated against live agent state after restart.
          }
        }
        if (startsTurn) {
          deps.holds.take(
            input.ptyId,
            input.mailboxHandle,
            input.messages,
            input.expectedTarget.processIncarnation,
            queuedInTurn
          )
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
      deps.settle(
        input.ptyId,
        input.flight,
        clearAndRedrive && !redriveClearedPointer ? input.mailboxHandle : undefined
      )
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
