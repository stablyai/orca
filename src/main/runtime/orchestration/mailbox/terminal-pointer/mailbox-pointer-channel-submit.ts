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

/** Sends a staged pointer through the agent's own prompt channel: one submission stands for the
 *  pointer text and its Enter, so the reservation settles as an Enter does. */
export function submitPointerThroughChannel(args: {
  channel: AgentPromptChannel
  text: string
  ptyId: string
  processIncarnation: string
  /** The terminal the prompt goes to, which takes its questions as the typed path records. */
  terminalHandle: string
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
  /** Whether this terminal still owns the mailbox, as the typed path rechecks before Enter. */
  ownsMailbox: () => boolean
}): void {
  const { ptyId, flight, mailboxHandle, newestSequence, state } = args
  const ids = flight.stagedMessageIds
  const target = { ptyId, processIncarnation: args.processIncarnation }
  const settleWith = (
    outcome: AgentPromptOutcome,
    releasePhases: readonly number[] = [MAILBOX_POINTER_ENTER_ATTEMPTED]
  ): void => {
    if (!state.isCurrentFlight(ptyId, flight)) {
      // A retired flight left its mail attempted; a refusal proves it never arrived, so it goes again.
      if (outcome === 'refused') {
        try {
          args.getDb()?.releaseMailboxPointerEnter(ids, target, releasePhases)
          args.redrive(mailboxHandle, true)
        } catch {
          // Runtime teardown can close the DB while a submission is settling.
        }
      }
      return
    }
    // Refused mail waits for its scheduled retry, not the parked delivery this settle drains.
    let excluded: string | null = null
    try {
      const db = args.getDb()
      if (outcome === 'submitted') {
        db?.settleMailboxPointerEnter(ids, target, [MAILBOX_POINTER_ENTER_ATTEMPTED], {
          kind: 'terminal',
          handle: args.terminalHandle
        })
        if (state.clearWatermark(mailboxHandle, newestSequence, ptyId, flight)) {
          args.redrive(mailboxHandle)
        }
      } else if (outcome === 'refused') {
        db?.releaseMailboxPointerEnter(ids, target, releasePhases)
        if (state.clearWatermark(mailboxHandle, newestSequence, ptyId, flight)) {
          excluded = mailboxHandle
          setTimeout(() => args.redrive(mailboxHandle, true), REFUSED_PROMPT_RETRY_MS).unref?.()
        }
      } else {
        // Like an unverifiable Enter: neither delivery nor a safe resend is proven.
        state.deactivateWatermark(mailboxHandle, newestSequence, ptyId, flight)
      }
    } catch {
      // Runtime teardown can close the DB while a submission is settling.
    } finally {
      args.settle(ptyId, flight, excluded)
    }
  }
  const unsentPhases = [MAILBOX_POINTER_WRITE_ATTEMPTED, MAILBOX_POINTER_ENTER_ATTEMPTED]
  // The flight holds until the release lands: settled first, a working edge would mark the mail delivered.
  const releaseUnsent = (): void => {
    if (state.isCurrentFlight(ptyId, flight)) {
      try {
        args.getDb()?.releaseMailboxPointerEnter(ids, target, unsentPhases)
      } catch {
        setTimeout(releaseUnsent, REFUSED_PROMPT_RETRY_MS).unref?.()
        return
      }
    }
    settleWith('refused', unsentPhases)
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
    releaseUnsent()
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
