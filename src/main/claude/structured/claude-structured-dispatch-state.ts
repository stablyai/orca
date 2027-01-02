import type { AgentJournalDispatchRejection } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalAnsweredTurnIdentity } from '#shared/agent-session/journal/agent-session-journal-types'

export type ClaudeStartedSend = { clientMessageId: string; requestedAt?: number }

export type ClaudeLateDispatchOutcome =
  | {
      clientMessageId: string
      providerIdentity: AgentJournalItemIdentity
      /** The running turn it opened or joined. */
      answeredInTurn?: AgentJournalAnsweredTurnIdentity
    }
  /** `unrun`: the CLI reported it removed the send without running it. */
  | ({ clientMessageId: string; state: 'rejected'; unrun?: true } & AgentJournalDispatchRejection)
  /** The CLI took the send and let it go unanswered: it may have run, so it is never re-sent. */
  | { clientMessageId: string; state: 'unknown'; reason: string }

export type ClaudeDispatchWaiter = {
  resolve: (uuid: string | null) => void
  acceptsResult: boolean
  /** Submission settled by the replay, or null for provider-control turns. */
  clientMessageId: string | null
  /** Client uuid echoed by Claude so a replay is tied to its own dispatch. */
  sentUuid: string
  /** Sequence used to identify the latest pending dispatch for control ownership. */
  dispatchSequence: number
  /** Host submission instant owned by this exact dispatch. */
  requestedAt: number | null
  /** Set when a provider replay settled this waiter, even one that arrived after it was retired. */
  settledUuid?: string
  /** A command the host named itself. Claude saves its transcript row under `sentUuid` but echoes
   *  no frame for it, so the `result` confirming it must not lend it that frame's uuid. */
  command?: boolean
  /** Sent as a steer: the open turn carries on with this send. */
  steers?: true
  /** The turn already open when this was sent, which it therefore cannot have opened. */
  openTurnIdAtSend?: string | null
  /** Settled with no echo (failed write, child exit, doubt after start); a replay may name it. */
  retired?: boolean
  /** The CLI's last non-terminal `command_lifecycle` state for this send; in memory only. */
  commandLifecycle?: 'queued' | 'started'
  /** Handed to a kept agent before this app opened, so it may have started unseen. */
  sentBeforeReopen?: true
  /** Sent as Claude's rename command; only its started window carries the user's new title. */
  renamesSession?: true
  /** Bounded digest/summary for compatibility CLIs that mint UUIDs. */
  replayContentKey: string
}

export type ClaudeHeldSendState = {
  dispatchWaiters: ClaudeDispatchWaiter[]
  /** Sends the frame being handled settled, until their settlements reach the host. */
  unreportedSettlements?: ReadonlySet<string>
  /** Called by whatever moves either of them. */
  noteHeldSendsMoved?: () => void
}
