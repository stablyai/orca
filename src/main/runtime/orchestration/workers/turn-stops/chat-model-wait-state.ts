import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalRowRef } from './journal-row-ref'

/** One working chat worker's watch: what its journal said since the watch began. */
export type ChatModelWait = {
  turnKey: string
  /** The provider turn whose rows this watch last saw open. */
  turnId?: string
  /** Host clock at the last journal change that was not a retry row. */
  activityAt: number
  /** Root tool calls running and prompts waiting on a person: the model is not what is awaited. */
  paused: Set<string>
  /** Items whose revisions never matter here (messages, reasoning, the turn row): no read needed.
   *  True for model output; false for a turn or status row (a context-usage update), which
   *  restarts the stopwatch but doesn't end a stall after a tool call. */
  plain: Map<string, boolean>
  /** Items being read; true when a change landed meanwhile and the read must run again. */
  reading: Map<string, boolean>
  lastRetry?: string
  retried: boolean
  /** The newest-created root tool call finished with nothing since; its journal id keys the stall.
   *  `at` is when it was seen finishing; `turn`, the turn it ran in. */
  tool?: { row: JournalRowRef; at: number; turn?: string }
  /** A turn already running when the watch began (an app restart): a tool still running in it
   *  is unknown here, so its quiet is not told as a stall. Undefined until the start read says. */
  blindTurn?: string | null
  /** The quiet already in mail: nothing to read or write until a change starts another. */
  told?: string
  /** When a notice for the quiet since `activityAt` began waiting on an item read still out. */
  settle?: { activityAt: number; since: number }
  /** A late timer (the machine slept) gives the provider until then; the quiet keeps its identity. */
  graceUntil?: number
  /** Where the journal stood after the last commit delivered here: a head read past it holds a
   *  commit not yet seen, so it can't name this quiet. */
  seen?: AgentJournalCursor
  /** The newest-created model output: a tool call created before it is not what the model awaits. */
  output?: JournalRowRef
  /** The journal head read out for the quiet since `since`: not started again for that quiet. */
  headRead?: { since: number; read: Promise<AgentJournalCursor | null> }
  /** Bumped by a journal reset: a read begun before it describes the replaced journal. */
  generation: number
  cancelTimer: () => void
  unsubscribe: () => void
}
