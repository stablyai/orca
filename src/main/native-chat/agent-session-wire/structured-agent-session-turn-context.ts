// What the host adds ahead of a person's words in a turn, beside the conversation's own ride-along.

import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnOpenerRows } from '../../../shared/agent-session/journal/agent-session-journal-turn-opener'
import type {
  AgentJournalMessageItem,
  AgentJournalPlainStatusItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionBotContextKeys } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionLaunchedInstructions } from '../../runtime/agent-session/records/agent-session-instructions-receipt'
import type { AgentSessionTurnCompletion } from '../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { JournalSqlReads } from '../agent-session-journal/journal-sql-reads'
import { readJournalTurnOpenerRows } from '../agent-session-journal/items/journal-turn-opener-rows'

export type StructuredAgentSessionTurnContextPlan = {
  /** Goes ahead of the person's words, before any automation results. */
  text: string
  /** The changed standing instructions in `text` (SOUL.md, Orca's rules), and `text` without them. */
  standing?: { text?: string; rules?: string; rest: string }
  /** A row for the turn, if any; written, like `given`, only once the agent took the turn. */
  note?: AgentJournalPlainStatusItem
  /** The row's own id, for a note the chat gets once; absent, the row is this turn's. */
  noteId?: string
  /** The host-owned instructions key this turn vouches for (it carries their update, or the launch
   *  gave them); recorded on the session once the agent took the turn. */
  instructionsKey?: string
  /** Keys of home files and recent-chats digest this turn vouches for; recorded once taken. */
  botContextKeys?: AgentSessionBotContextKeys
  /** The agent may have taken the turn. Invalidate affected bases without confirming delivery. */
  uncertain?: () => AgentSessionBotContextKeys | undefined
  /** Same plan without its shared-lessons catalog, used when the pre-send durable marker cannot be saved. */
  withoutSharedLessons?: () => StructuredAgentSessionTurnContextPlan | null
  /** The agent took the turn: what was sent is now what it has. `instructionsRecorded` says whether
   *  `instructionsKey`'s receipt was written; when not, the next turn sends them again. */
  given: (receipt: { instructionsRecorded: boolean }) => void
}

/** Receipts to overwrite after a send that wrote them never ran. */
export type StructuredAgentSessionUnrunContext = {
  keys: AgentSessionBotContextKeys
  instructionsKey?: string
}

/** The session record's instructions receipt when the turn was planned (null: none, after a reset
 *  or before any); absent when unread. */
type HeldInstructions = string | null | undefined

export type CompactionPrompt = {
  context: string
  source: 'opening' | 'opening-or-launch'
  created: boolean
}

export type StructuredAgentSessionTurnContext = {
  /** Read at handover of a person's message; null adds nothing. */
  plan: (
    sessionId: string,
    message: AgentJournalMessageItem,
    held?: HeldInstructions,
    clientMessageId?: string,
    /** `agentSessionInstructionsContext` when the turn was planned. */
    context?: string
  ) => Promise<StructuredAgentSessionTurnContextPlan | null>
  /** What the agent has yet to learn (a launch's leftovers, a later link, outside changes to the
   *  bot's files) for a turn `plan` doesn't ride (a worker's report, an attachment); `plan` carries
   *  it on a person's words. Null adds nothing. */
  launchUpdate?: (
    sessionId: string,
    message: AgentJournalMessageItem,
    held?: HeldInstructions,
    clientMessageId?: string,
    /** `agentSessionInstructionsContext` when the turn was planned. */
    context?: string
  ) => Promise<StructuredAgentSessionTurnContextPlan | null>
  /** The host instructions key this session's launch rendered, and whether its start gives them to
   *  any context (an agent that rebuilds its prompt) rather than only a new one. Null: none. */
  launchedInstructions?: (sessionId: string) => AgentSessionLaunchedInstructions | null
  /** Confirm the standing prompt only once the provider's opened handle commits. */
  openedInstructions?: (sessionId: string, prompt: CompactionPrompt | null) => void
  /** A provider proved this input never ran after admitting it on write. */
  unrun?: (
    sessionId: string,
    clientMessageId: string
  ) => StructuredAgentSessionUnrunContext | undefined
  /** An interrupted provider may have lost input already accepted on write. */
  providerDisconnected?: (sessionId: string) => void
  /** The provider compacted this conversation; earlier turn updates may have been summarized away.
   *  `held`: the receipts it had, for a chat this host has not started an agent for yet. */
  compacted?: (sessionId: string, held?: AgentSessionBotContextKeys, liveContext?: string) => void
  /** Monotonic per-session compaction counter; lets an in-flight turn drop stale keys in `taken`. */
  compactionGeneration?: (sessionId: string) => number
  /** What this person's message alone needs said, such as who the bots it names are; rides with
   *  it whatever the turn, attachments too. Null adds nothing. */
  mentions?: (sessionId: string, message: AgentJournalMessageItem) => Promise<string | null>
  /** What a message needs said about who writes it, once per writer; `joins` when it is added to the
   *  running turn. Asked of every message, rides with all but a command. Null adds nothing. */
  writerLine?: (
    sessionId: string,
    message: AgentJournalMessageItem,
    joins: boolean
  ) => Promise<{ text: string; given: () => void } | null>
  /** How to answer agent mail, for mail to a chat not known to hold it in this `context`
   *  (`agentSessionInstructionsContext`). Rides on a running turn too. Null adds nothing. */
  mailRule?: (
    sessionId: string,
    message: AgentJournalMessageItem,
    chat: { agent: string | undefined; context: string }
  ) => { text: string; given: () => void } | null
  /** A person's message started a turn, whether or not it carries the plan (attachments don't). */
  handedOver?: (sessionId: string, message: AgentJournalMessageItem) => void
  /** Releases host-scoped background watchers and timers on runtime teardown. */
  dispose?: () => void
  /** A turn was observed running (including provider wake-ups that did not arrive via handover). */
  turnRunning?: (sessionId: string) => void
  /** A turn in this conversation ended, whoever started it; `readItems` reads its journal. */
  turnEnded?: (
    sessionId: string,
    /** The ended request's turn id, as its completion names it (a turn row's `turnId`). */
    turnId: string,
    /** The ended turn's rows and prompt and every row after `since`, through the head, with their
     *  turns' openers resolved; never the whole journal. */
    readItems: (since: number | null) => Promise<TurnEndedRows>,
    /** Writes a note into the conversation for its clients; the same id again revises it. */
    writeNote?: (clientMessageId: string, body: AgentJournalPlainStatusItem) => Promise<void>,
    /** How the turn ended, as its completion says. */
    ended?: TurnEndedVerdict,
    /** Persists self-edited home file keys into an already-receipted session record. */
    recordBotContextKeys?: (keys: AgentSessionBotContextKeys) => void
  ) => void
  /** A turn's reply is final: told once when the turn ends, before work it started finishes.
   *  `turnEnded` waits for that work and never hears an end a later turn superseded meanwhile.
   *  `readItems` reads its journal as `turnEnded`'s does. `placed`, when a sent message still waited
   *  then, resolves once that message can no longer join the turn: which message it answers is
   *  unknown until then. */
  turnReplied?: (
    sessionId: string,
    turnId: string,
    readItems: (since: number | null) => Promise<TurnEndedRows>,
    placed?: Promise<void>
  ) => void
}

export type TurnEndedVerdict = Pick<AgentSessionTurnCompletion, 'outcome' | 'awaitingUser'>

/** A turn end's rows, and the journal's head when they were read (absent: their newest row's). */
export type TurnEndedRows = AgentJournalTurnOpenerRows & { cursor?: AgentJournalCursor }

/** `turnEnded`'s `readItems`: a bounded window even on a chat's first end, whatever the chat holds. */
export async function readTurnEndedItems(
  reads: Pick<JournalSqlReads, 'operationWindow' | 'canonicalItemIds'>,
  turnId: string,
  since: number | null
): Promise<TurnEndedRows> {
  const { snapshot } = await reads.operationWindow({
    caller: 'turn-context',
    ...(since === null ? {} : { afterSequence: since }),
    turnIds: [turnId],
    anchorsOnly: true,
    withoutTurnAhead: true,
    withoutToolOutput: true
  })
  return {
    ...(await readJournalTurnOpenerRows(reads, snapshot.items)),
    cursor: snapshot.cursor
  }
}
