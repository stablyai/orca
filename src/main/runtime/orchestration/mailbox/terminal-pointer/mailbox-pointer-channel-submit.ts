import {
  MAILBOX_POINTER_ENTER_ATTEMPTED,
  MAILBOX_POINTER_WRITE_ATTEMPTED
} from '../../db/messages/mailbox-pointer-enter-state'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type {
  OrchestrationMailboxDeliveryFlight,
  OrchestrationMailboxPointerState
} from './mailbox-pointer-state'

/** `refused`: the prompt never reached the agent; `unverifiable`: it may have. */
export type AgentPromptOutcome = 'submitted' | 'refused' | 'unverifiable'
/** Submits a prompt as a turn of the agent's own, without typing into its terminal; `isCurrent`
 *  is asked when the agent takes it, and a stale prompt is refused instead. */
export type AgentPromptChannel = (
  text: string,
  isCurrent: () => boolean
) => Promise<AgentPromptOutcome>

/** A prompt the agent declined is offered again only after this, so a refusing hook cannot spin. */
export const REFUSED_PROMPT_RETRY_MS = 5000

type PointerReleaseArgs = {
  ptyId: string
  processIncarnation: string
  mailboxHandle: string
  newestSequence: number
  flight: OrchestrationMailboxDeliveryFlight
  state: OrchestrationMailboxPointerState
  getDb: () => OrchestrationDb | null
  settle: (
    ptyId: string,
    flight: OrchestrationMailboxDeliveryFlight,
    excludedMailbox?: string | null
  ) => void
  redrive: (mailboxHandle: string, force?: boolean) => void
}

/** Releases a pointer's reservation, retrying while that fails; only then does a current flight
 *  clear its watermark, settle and offer the mail again after `redriveDelayMs` (a refusal pauses
 *  so a refusing hook cannot spin). Until the release lands the flight holds: settled first, a
 *  working edge or recovery would mark the mail delivered. A retired flight releases only the mail
 *  it still claims (see `MailboxPointerClaimHolds`). */
export function releasePointerReservation(
  args: PointerReleaseArgs,
  releasePhases: readonly number[],
  redriveDelayMs = REFUSED_PROMPT_RETRY_MS
): void {
  const { ptyId, flight, mailboxHandle, newestSequence, state } = args
  state.claims.hold(ptyId, flight)
  try {
    args
      .getDb()
      ?.releaseMailboxPointerEnter(
        flight.stagedMessageIds,
        { ptyId, processIncarnation: args.processIncarnation },
        releasePhases
      )
  } catch {
    setTimeout(
      () => releasePointerReservation(args, releasePhases, redriveDelayMs),
      REFUSED_PROMPT_RETRY_MS
    ).unref?.()
    return
  }
  state.claims.drop(ptyId, flight)
  if (!state.isCurrentFlight(ptyId, flight)) {
    try {
      args.redrive(mailboxHandle, true)
    } catch {
      // Runtime teardown can close the DB while a submission is settling.
    }
    return
  }
  // Delayed mail waits for its scheduled retry, not the parked delivery this settle drains.
  let excluded: string | null = null
  try {
    if (state.clearWatermark(mailboxHandle, newestSequence, ptyId, flight)) {
      if (redriveDelayMs > 0) {
        excluded = mailboxHandle
        setTimeout(() => args.redrive(mailboxHandle, true), redriveDelayMs).unref?.()
      } else {
        args.redrive(mailboxHandle, true)
      }
    }
  } catch {
    // Runtime teardown can close the DB while a submission is settling.
  } finally {
    args.settle(ptyId, flight, excluded)
  }
}

/** Sends a staged pointer through the agent's own prompt channel: one submission stands for the
 *  pointer text and its Enter, so the reservation settles as an Enter does. */
export function submitPointerThroughChannel(
  args: PointerReleaseArgs & {
    channel: AgentPromptChannel
    text: string
    /** The terminal the prompt goes to, which takes its questions as the typed path records. */
    terminalHandle: string
    /** Whether this terminal still owns the mailbox, as the typed path rechecks before Enter. */
    ownsMailbox: () => boolean
  }
): void {
  const { ptyId, flight, mailboxHandle, newestSequence, state } = args
  const ids = flight.stagedMessageIds
  const target = { ptyId, processIncarnation: args.processIncarnation }
  state.claims.hold(ptyId, flight)
  const ownsMailboxNow = (): boolean => {
    try {
      return args.ownsMailbox()
    } catch {
      return true
    }
  }
  const settleWith = (
    outcome: AgentPromptOutcome,
    releasePhases: readonly number[] = [MAILBOX_POINTER_ENTER_ATTEMPTED]
  ): void => {
    if (outcome === 'refused') {
      releasePointerReservation(args, releasePhases)
      return
    }
    if (!state.isCurrentFlight(ptyId, flight)) {
      state.claims.drop(ptyId, flight)
      return
    }
    if (outcome === 'submitted' && !ownsMailboxNow()) {
      // The mailbox moved after its notice was taken: point its new owner at the mail too, as
      // repointUnreadRunMail does for mail pointed before the move.
      releasePointerReservation(args, [MAILBOX_POINTER_ENTER_ATTEMPTED], 0)
      return
    }
    if (outcome === 'submitted') {
      try {
        args.getDb()?.settleMailboxPointerEnter(ids, target, [MAILBOX_POINTER_ENTER_ATTEMPTED], {
          taker: { kind: 'terminal', handle: args.terminalHandle },
          // Settled only for a submitted pointer, so the take is in the terminal's own turn.
          inTurn: true
        })
      } catch {
        // Held like a failed release: the watermark clears only once the mail is marked delivered.
        setTimeout(() => settleWith(outcome), REFUSED_PROMPT_RETRY_MS).unref?.()
        return
      }
    }
    state.claims.drop(ptyId, flight)
    try {
      if (outcome === 'unverifiable') {
        // Like an unverifiable Enter: neither delivery nor a safe resend is proven.
        state.deactivateWatermark(mailboxHandle, newestSequence, ptyId, flight)
      } else if (state.clearWatermark(mailboxHandle, newestSequence, ptyId, flight)) {
        args.redrive(mailboxHandle)
      }
    } catch {
      // Runtime teardown can close the DB while a submission is settling.
    } finally {
      args.settle(ptyId, flight)
    }
  }
  try {
    const db = args.getDb()
    // Recorded before the hand-off: a retirement mid-submission must not release mail that may have arrived.
    if (
      db &&
      !db.markMailboxPointerEnterAttempted(ids, target) &&
      db.areUnreadMessages(mailboxHandle, ids)
    ) {
      // The unread mail lost its claim to a release or an earlier submission; nothing is sent.
      settleWith('refused')
      return
    }
  } catch {
    // Unrecorded, the hand-off could never settle the reservation; nothing is sent, so release it.
    settleWith('refused', [MAILBOX_POINTER_WRITE_ATTEMPTED, MAILBOX_POINTER_ENTER_ATTEMPTED])
    return
  }
  // A retired flight's mail may already be marked delivered by a working edge, so only a current
  // flight refuses: its release still holds the reservation.
  const isCurrent = (): boolean => !state.isCurrentFlight(ptyId, flight) || args.ownsMailbox()
  args.channel(args.text, isCurrent).then(
    (outcome) => settleWith(outcome),
    () => settleWith('unverifiable')
  )
}
