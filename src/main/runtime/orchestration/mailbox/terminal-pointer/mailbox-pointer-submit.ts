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
  preparePtyScreenBeforeEnter: (ptyId: string, options?: { deferred?: boolean }) => Promise<void>
  confirmForegroundBeforeEnter: (ptyId: string) => Promise<LaunchedAgentForeground>
  isPtyBlockedBeforeEnter: (ptyId: string) => boolean
  canResumeDeferredEnter: (ptyId: string) => boolean
  readTypedInputRevision: (ptyId: string) => number
  verifyDeferredPointerInComposer: (ptyId: string, pointer: string) => DeferredPointerComposerState
  armDeliveryRecheck: (ptyId: string) => void
  retryFailedWrite: (ptyId: string, error: unknown) => void
  waitsForLock: (ptyId: string) => boolean
  writePty: (ptyId: string, data: string) => WriteSettlement | Promise<WriteSettlement>
  readSubmitInput: (ptyId: string) => Promise<string>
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

type PointerSubmitInput = {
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

/** What one submit has done so far; finishPointerSubmit settles the reservation from it. */
type PointerSubmitOutcome = {
  /** Release the reservation: the mail is unsent, and is offered again now or only later. */
  clear: 'no' | 'redrive' | 'without-redrive'
  submitted: boolean
  /** The terminal keeps the notice, so nothing types another one over it. */
  releaseWithoutRedrive: boolean
  /** False once another flight owns the reservation. */
  finalizeReservation: boolean
  /** An Enter may have been pressed, so a later error proves nothing about the mail. */
  preserveAmbiguousDelivery: boolean
  deferredUntilIdle: boolean
  queuedInTurn: number | null
  expectedPhase: typeof MAILBOX_POINTER_WRITE_ATTEMPTED | typeof MAILBOX_POINTER_ENTER_ATTEMPTED
}

export function submitOrchestrationMailboxPointer(
  deps: PointerSubmitDependencies,
  input: PointerSubmitInput
): void {
  const outcome: PointerSubmitOutcome = {
    clear: 'no',
    submitted: false,
    releaseWithoutRedrive: false,
    finalizeReservation: true,
    preserveAmbiguousDelivery: false,
    deferredUntilIdle: false,
    queuedInTurn: null,
    expectedPhase: MAILBOX_POINTER_WRITE_ATTEMPTED
  }
  void deps
    .isLeafPtyProvenAbsent(input.ptyId)
    .then((absent) => pressEnterWhenReady(deps, input, outcome, absent))
    .catch(() => {
      if (!outcome.preserveAmbiguousDelivery) {
        outcome.clear = 'without-redrive'
      }
    })
    .finally(() => finishPointerSubmit(deps, input, outcome))
}

async function pressEnterWhenReady(
  deps: PointerSubmitDependencies,
  input: PointerSubmitInput,
  outcome: PointerSubmitOutcome,
  absent: boolean
): Promise<void> {
  const { ptyId } = input
  if (absent) {
    outcome.clear = 'redrive'
    return
  }
  // Every wait below can outlive this flight; a newer one then owns the reservation.
  const superseded = (): boolean => {
    if (deps.state.isCurrentFlight(ptyId, input.flight)) {
      return false
    }
    outcome.finalizeReservation = false
    return true
  }
  if (superseded()) {
    return
  }
  await deps.preparePtyScreenBeforeEnter(ptyId, { deferred: input.resumedFromDeferral === true })
  if (superseded()) {
    return
  }
  const submitInput = await deps.readSubmitInput(ptyId)
  const foreground = await deps.confirmForegroundBeforeEnter(ptyId)
  if (superseded()) {
    return
  }
  const terminal = terminalReadyForEnter(deps, input, outcome, foreground)
  if (!terminal || !claimEnter(deps, input, outcome)) {
    return
  }
  const confirmSubmit = deps.armSubmitCheck(
    terminal.handle,
    ptyId,
    input.pointer,
    () =>
      deps.state.isCurrentFlight(ptyId, input.flight) &&
      deps.resolveSubmitTarget(ptyId)?.processIncarnation ===
        input.expectedTarget.processIncarnation
  )
  outcome.queuedInTurn = deps.getRunningTurnStart(ptyId)
  const enterSettlement = await deps.writePty(ptyId, submitInput)
  outcome.submitted = enterSettlement.outcome === 'accepted'
  if (superseded()) {
    return
  }
  // Unverifiable Enter stays attempted: neither delivery nor safe resend is proven.
  if (enterSettlement.outcome === 'refused') {
    outcome.releaseWithoutRedrive = true
  }
  if (outcome.submitted && confirmSubmit) {
    const held = await confirmSubmit()
    if (!superseded() && held) {
      // Left in the prompt: no redrive types another notice over it.
      outcome.releaseWithoutRedrive = true
      deps.reportHeldNotice(terminal, messageIdsOf(input))
    }
  }
}

/** The terminal to press Enter in, or null once the outcome says why not now. */
function terminalReadyForEnter(
  deps: PointerSubmitDependencies,
  input: PointerSubmitInput,
  outcome: PointerSubmitOutcome,
  foreground: LaunchedAgentForeground
): OrchestrationMailboxTerminal | null {
  const { ptyId, expectedTarget } = input
  const target = deps.resolveSubmitTarget(ptyId)
  const terminal =
    target?.terminal.handle === expectedTarget.terminal.handle &&
    target.processIncarnation === expectedTarget.processIncarnation
      ? target.terminal
      : null
  const sameMailbox =
    terminal && deps.mailboxOwner.resolve(terminal, input.mailboxHandle) === input.mailboxHandle
  const queueSafe = !!terminal && isMailboxTerminalTakingInput(terminal)
  const blocked = isEnterBlocked(deps, input)
  if (!terminal || !sameMailbox) {
    outcome.clear = 'redrive'
    return null
  }
  if (foreground === 'shell') {
    // The agent left after its notice was typed: a shell would run it, so it stays unsent.
    outcome.clear = 'without-redrive'
    return null
  }
  if (foreground === 'unknown') {
    deferUnreadableEnter(deps, input, outcome)
    return null
  }
  if ((terminal.lastAgentStatusObservedLive && terminal.lastAgentStatus === null) || blocked) {
    // A neutral title can outlive the foreground check, and an open dialog (or unreadable agy
    // screen) would take the Enter as its answer; no Enter has been attempted yet.
    deferEnter(deps, input, outcome)
    return null
  }
  if (!queueSafe) {
    outcome.releaseWithoutRedrive = true
    return null
  }
  if (input.resumedFromDeferral) {
    const composerState = deps.verifyDeferredPointerInComposer(ptyId, input.pointer)
    if (composerState === 'unreadable') {
      deferUnreadableEnter(deps, input, outcome)
      return null
    }
    const typedOver =
      composerState === 'unrecognized' &&
      deps.readTypedInputRevision(ptyId) !== input.flight.typedInputRevisionAtWrite
    if (composerState === 'missing' || typedOver) {
      // Staged notice no longer owns the composer (cleared or replaced by a draft): release
      // without pressing Enter or stamping delivered_at so redrive handles admission safely.
      outcome.clear = 'redrive'
      return null
    }
  }
  return terminal
}

function isEnterBlocked(deps: PointerSubmitDependencies, input: PointerSubmitInput): boolean {
  if (input.resumedFromDeferral) {
    return !deps.canResumeDeferredEnter(input.ptyId)
  }
  const typedSinceWrite =
    deps.readTypedInputRevision(input.ptyId) !== input.flight.typedInputRevisionAtWrite
  return typedSinceWrite || deps.isPtyBlockedBeforeEnter(input.ptyId)
}

function deferEnter(
  deps: PointerSubmitDependencies,
  input: PointerSubmitInput,
  outcome: PointerSubmitOutcome,
  unreadableResumes = input.unreadableResumes ?? 0
): void {
  holdEnter(deps, input, outcome, unreadableResumes)
  deps.armDeliveryRecheck(input.ptyId)
}

/** Keeps the flight, so the next offer to this terminal decides its Enter again. */
function holdEnter(
  deps: PointerSubmitDependencies,
  input: PointerSubmitInput,
  outcome: PointerSubmitOutcome,
  unreadableResumes = input.unreadableResumes
): void {
  deps.state.deferFlightUntilIdle(input.ptyId)
  input.flight.submitEnter = () =>
    submitOrchestrationMailboxPointer(deps, {
      ...input,
      resumedFromDeferral: true,
      unreadableResumes
    })
  outcome.deferredUntilIdle = true
}

function deferUnreadableEnter(
  deps: PointerSubmitDependencies,
  input: PointerSubmitInput,
  outcome: PointerSubmitOutcome
): void {
  const nextUnreadableResumes = (input.unreadableResumes ?? 0) + 1
  if (nextUnreadableResumes >= MAX_UNREADABLE_DEFERRED_RESUMES) {
    // Permanently wedged screen: release without Enter, stamp, or immediate busy-redrive.
    outcome.clear = 'without-redrive'
    return
  }
  deferEnter(deps, input, outcome, nextUnreadableResumes)
}

/** Records the coming Enter before it is pressed; false when it must not be. */
function claimEnter(
  deps: PointerSubmitDependencies,
  input: PointerSubmitInput,
  outcome: PointerSubmitOutcome
): boolean {
  if (deps.waitsForLock(input.ptyId)) {
    holdEnter(deps, input, outcome)
    return false
  }
  const db = deps.getDb()
  const messageIds = messageIdsOf(input)
  let recorded: boolean | undefined
  try {
    recorded = db?.mailboxPointers.markMailboxPointerEnterAttempted(
      messageIds,
      reservationTargetOf(input)
    )
  } catch (error) {
    holdEnter(deps, input, outcome)
    deps.retryFailedWrite(input.ptyId, error)
    return false
  }
  outcome.preserveAmbiguousDelivery = true
  if (recorded) {
    outcome.expectedPhase = MAILBOX_POINTER_ENTER_ATTEMPTED
    return true
  }
  // Unread mail lost its claim to an earlier Enter or a release; read mail still gets its Enter.
  return db?.inbox.areUnreadMessages(input.mailboxHandle, messageIds) === false
}

function finishPointerSubmit(
  deps: PointerSubmitDependencies,
  input: PointerSubmitInput,
  outcome: PointerSubmitOutcome
): void {
  if (outcome.deferredUntilIdle) {
    return
  }
  const { mailboxHandle, ptyId, flight } = input
  let released = false
  if (outcome.finalizeReservation) {
    if (!settleReservation(deps, input, outcome)) {
      return
    }
    if (outcome.submitted && !outcome.releaseWithoutRedrive) {
      deps.holds.take(
        ptyId,
        mailboxHandle,
        input.messages,
        input.expectedTarget.processIncarnation,
        outcome.queuedInTurn
      )
    }
    released =
      outcome.submitted || outcome.clear !== 'no' || outcome.releaseWithoutRedrive
        ? deps.state.clearWatermark(mailboxHandle, input.newestSequence, ptyId, flight)
        : deps.state.deactivateWatermark(mailboxHandle, input.newestSequence, ptyId, flight)
  }
  deps.settle(ptyId, flight, outcome.clear === 'without-redrive' ? mailboxHandle : undefined)
  if (released && !outcome.releaseWithoutRedrive && outcome.clear !== 'without-redrive') {
    deps.redrive(mailboxHandle, outcome.clear === 'redrive')
  }
}

/** False when a release could not be saved: settled now, the mail would count as shown. */
function settleReservation(
  deps: PointerSubmitDependencies,
  input: PointerSubmitInput,
  outcome: PointerSubmitOutcome
): boolean {
  const { submitted, releaseWithoutRedrive, expectedPhase } = outcome
  if (outcome.clear !== 'no') {
    try {
      deps
        .getDb()
        ?.mailboxPointers.releaseMailboxPointerEnter(
          messageIdsOf(input),
          reservationTargetOf(input),
          [expectedPhase]
        )
    } catch (error) {
      if (deps.state.isCurrentFlight(input.ptyId, input.flight)) {
        holdEnter(deps, input, outcome)
        deps.retryFailedWrite(input.ptyId, error)
      }
      return false
    }
  } else if (submitted || releaseWithoutRedrive) {
    try {
      // Submitted, or left in the same terminal with no redrive: that terminal took it.
      deps
        .getDb()
        ?.mailboxPointers.settleMailboxPointerEnter(
          messageIdsOf(input),
          reservationTargetOf(input),
          [expectedPhase],
          {
            taker: { kind: 'terminal', handle: input.expectedTarget.terminal.handle },
            // A refused Enter, or one left in the prompt, starts no turn.
            inTurn: submitted && !releaseWithoutRedrive
          }
        )
    } catch {
      // A surviving pending row is revalidated against live agent state after restart.
    }
  }
  return true
}

const messageIdsOf = (input: PointerSubmitInput): string[] =>
  input.messages.map((message) => message.id)

const reservationTargetOf = (input: PointerSubmitInput) => ({
  ptyId: input.ptyId,
  processIncarnation: input.expectedTarget.processIncarnation
})
