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
  /** Rows awaiting a point read, with the commit that last changed each. */
  queued: Map<string, number>
  inFlight?: string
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
  /** The quiet already in mail: nothing to read or write until a change starts another, or the
   *  stall's label becomes known for it. */
  told?: string
  /** The start turn's read has begun: it runs once, and ending the watch aborts it. */
  turnRead?: AbortController
  /** The root tool whose stall went out with its label: never told again in this watch. */
  toldTool?: string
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

/** A watch whose start read failed: only a turn it saw begin has its quiet told as a stall. */
export const BLIND_UNKNOWN = '\u0000unknown'

export function applyPlainRevision(
  watch: ChatModelWait,
  itemId: string,
  seq: number,
  now: () => number
): boolean {
  const output = watch.plain.get(itemId)
  if (output === undefined) {
    return false
  }
  watch.activityAt = now()
  watch.lastRetry = undefined
  if (output) {
    watch.lastOther = Math.max(watch.lastOther, seq)
  }
  return true
}

/** The finished tool the journal ends on, if nothing came after it. In a turn begun before the
 *  watch, a parallel call may still run unseen: no stall label. */
export function labelledTool(watch: ChatModelWait): ChatModelWait['tool'] {
  const { tool, blindTurn, lastOther } = watch
  if (!tool || tool.seq <= lastOther || blindTurn === undefined || tool.turn === blindTurn) {
    return undefined
  }
  return blindTurn !== BLIND_UNKNOWN || (tool.turn !== undefined && watch.turnsBegun.has(tool.turn))
    ? tool
    : undefined
}

/** Rows still being read, or a finished tool whose turn's start is not yet known: the label and
 *  the head may still change. */
export function readsOut(watch: ChatModelWait): boolean {
  return (
    watch.inFlight !== undefined ||
    watch.queued.size > 0 ||
    (watch.tool !== undefined && watch.blindTurn === undefined)
  )
}

/** The quiet's identity: its tool once every read is in, else the quiet's own start. */
export function quietKey(watch: ChatModelWait): string {
  // A stall told with its label stays that stall until output or another tool moves past it.
  const told = labelledTool(watch)
  if (told && told.row.itemId === watch.toldTool) {
    return `tool:${told.row.itemId}`
  }
  const tool = readsOut(watch) ? undefined : labelledTool(watch)
  return tool ? `tool:${tool.row.itemId}` : `${watch.turnKey}:${watch.activityAt}`
}
