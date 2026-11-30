import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalRowRef } from './journal-row-ref'

/** One working chat worker's watch: what its journal said since the watch began. */
export type ChatModelWait = {
  startedAt: number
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
  /** Rows being read, with the commit that last changed each; `again` when one landed meanwhile. */
  reading: Map<string, { again: boolean; seq: number }>
  /** The last commit that changed model output, or ended or began a turn: a finished tool is the
   *  journal's last word only when its own last commit is later. */
  lastOther: number
  /** Turns whose start this watch saw: their tools were all seen too. */
  turnsBegun: Set<string>
  lastRetry?: string
  retried: boolean
  /** The root tool last seen finishing, at the commit `seq` that finished it; `at` is when it was
   *  seen; `turn`, the turn it ran in. */
  tool?: { row: JournalRowRef; seq: number; at: number; turn?: string }
  /** A turn already running when the watch began (an app restart): a tool still running in it
   *  is unknown here, so its quiet is not told as a stall. Undefined until the start read says. */
  blindTurn?: string | null
  /** The quiet already in mail, and whether it went with the stall's label: nothing to read or
   *  write until a change starts another, or the label becomes known. */
  told?: { activityAt: number; quiet: string; labelled: boolean }
  /** When a notice for the quiet since `activityAt` began waiting on an item read still out. */
  settle?: { activityAt: number; since: number }
  /** A late timer (the machine slept) gives the provider until then; the quiet keeps its identity. */
  graceUntil?: number
  /** Where the journal stood after the last publication delivered here. */
  seen?: AgentJournalCursor
  /** Bumped by a journal reset: a read begun before it describes the replaced journal. */
  generation: number
  cancelTimer: () => void
  unsubscribe: () => void
}
