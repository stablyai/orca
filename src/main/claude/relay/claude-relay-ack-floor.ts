import type { ProviderRelayAckFloor } from '../../provider-relay/relayed-provider-output'
import { parseClaudeRelayFrame, type ClaudeRelayFrame } from './claude-relay-frame'
import { isPlainRecord } from '#shared/validation/plain-record'

function scopeOf(frame: ClaudeRelayFrame): string {
  return `${String(frame.session_id ?? '')}/${String(frame.parent_tool_use_id ?? '')}`
}

/** The scope of the subagent a tool call launched: its frames carry that call's id. */
function subagentScope(frame: ClaudeRelayFrame, launchingCall: string): string {
  return `${String(frame.session_id ?? '')}/${launchingCall}`
}

function contentIds(frame: ClaudeRelayFrame, type: string, key: string): string[] {
  const message = isPlainRecord(frame.message) ? frame.message : null
  const content = Array.isArray(message?.content) ? message.content : []
  return content.flatMap((part) =>
    isPlainRecord(part) && part.type === type && typeof part[key] === 'string' ? [part[key]] : []
  )
}

/** The first of the ascending `seqs` at or past `from`, or infinity when none is. */
function firstAtOrPast(seqs: readonly number[], from: number): number {
  let low = 0
  let high = seqs.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (seqs[mid] < from) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  return seqs[low] ?? Number.POSITIVE_INFINITY
}

const TYPE_PREFIX = '{"type":"'
/** What a line of each type must contain to matter; null parses it, a type not listed is skipped. */
const NEEDLES: Readonly<Record<string, string | null>> = {
  stream_event: '"message_st',
  assistant: '"tool_use"',
  user: '"tool_result"',
  system: '"task_',
  result: null
}
/** A line that doesn't start with its type (no CLI writes one) is checked the slow way. */
const UNORDERED_NEEDLES = ['"message_st', '"assistant"', '"result"', '"tool_result"', '"task_']

/** Whether a line is worth parsing, for one prefix read and at most one scan: the CLI writes `type`
 *  first. Only stream starts and stops, tool calls, tool results, task ends and results matter. */
function mayMoveFloor(line: string): boolean {
  if (!line.startsWith(TYPE_PREFIX)) {
    return UNORDERED_NEEDLES.some((key) => line.includes(key))
  }
  const needle = NEEDLES[line.slice(TYPE_PREFIX.length, line.indexOf('"', TYPE_PREFIX.length))]
  return needle === null || (needle !== undefined && line.includes(needle))
}

/**
 * A streamed Claude message is matched to its final frame in memory, and a tool call to its result,
 * so a later attach must replay from the `message_start`: acks stop just before the oldest message
 * whose final hasn't landed or whose tool calls haven't returned.
 */
export function claudeRelayAckFloor(): ProviderRelayAckFloor & {
  floor: (through?: number) => number | null
} {
  /** Each stream scope's open message, by the seq of its `message_start`. */
  const open = new Map<string, number>()
  /** Each scope's stopped messages in order, each held until the reader is past its stop: the
   *  floor sees a line when it is pushed, ahead of a paused reader. */
  const closed = new Map<string, { start: number; stop: number }[]>()
  /** Each scope's latest `message_start`, for the tool calls in its later final frames. */
  const starts = new Map<string, number>()
  /** Unreturned tool calls, by the seq of their message's `message_start`, and their scope. */
  const tools = new Map<string, { seq: number; scope: string }>()
  /** The same calls by scope, so ending a scope visits only its own. */
  const toolsByScope = new Map<string, Set<string>>()
  const dropTool = (id: string): void => {
    const tool = tools.get(id)
    if (tool) {
      tools.delete(id)
      toolsByScope.get(tool.scope)?.delete(id)
    }
  }
  /** Tool calls that launched a background task; their subagent outlives the call's result. */
  const backgroundLaunches = new Set<string>()
  /** Each running task's launching call, for one moved to the background after it started. */
  const launchOf = new Map<string, string>()
  /** Streams whose open message a forced ack released: every ack is a cut until it ends, so a
   *  reattach moves the tail it replays to a continuation row instead of a fresh one. */
  const releasedOpen = new Set<string>()
  /** Ends a scope at line `at`: what it opened through then goes (an ending line opens nothing, and a
   *  lift can move an older start onto it), what opened since stays. */
  const closeScope = (scope: string, at: number): void => {
    for (const map of [open, starts]) {
      if ((map.get(scope) ?? Number.POSITIVE_INFINITY) <= at) {
        map.delete(scope)
      }
    }
    if (!open.has(scope)) {
      releasedOpen.delete(scope)
    }
    for (const id of toolsByScope.get(scope) ?? []) {
      if ((tools.get(id)?.seq ?? Number.POSITIVE_INFINITY) <= at) {
        dropTool(id)
      }
    }
    if (toolsByScope.get(scope)?.size === 0) {
      toolsByScope.delete(scope)
    }
  }
  /** Scope ends (and a root result's lift), seen as lines are pushed, ahead of a paused reader:
   *  each applies only once the reader is past it, so a crash before then still replays whole. */
  const ends: { seq: number; scope: string; lift: boolean }[] = []
  const endsThrough = (through: number): void => {
    const due = ends.findIndex((end) => end.seq > through)
    const lifts: number[] = []
    for (const end of ends.splice(0, due === -1 ? ends.length : due)) {
      closeScope(end.scope, end.seq)
      if (end.lift) {
        keepAfter(end.seq)
        lifts.push(end.seq)
      }
    }
    liftStopped(lifts)
  }
  /** Lifts applied once the reader is past them, after a stream that crossed one may have stopped:
   *  each stop is visited once for all of them (`lifts` ascend), never once per lift. */
  const liftStopped = (lifts: readonly number[]): void => {
    const last = lifts.at(-1)
    if (last === undefined) {
      return
    }
    for (const stopped of closed.values()) {
      for (const message of stopped) {
        if (message.start > last) {
          continue
        }
        // The stream crossed the first lift at or past its start if it stopped after it.
        cut ||= firstAtOrPast(lifts, message.start) < message.stop
        message.start = last + 1
      }
    }
  }
  /** A lift past a still-streaming message's start: the next ack reports the cut. */
  let cut = false
  /** A root result ends its turn, which the chat has saved: a replay never starts before it, so
   *  work still open past it (a background subagent's) is kept from the line after; a reattach
   *  restores such a running tool call from its saved row. */
  const keepAfter = (seq: number): void => {
    for (const from of open.values()) {
      cut ||= from <= seq
    }
    for (const map of [open, starts]) {
      for (const [scope, from] of map) {
        map.set(scope, Math.max(from, seq + 1))
      }
    }
    for (const tool of tools.values()) {
      tool.seq = Math.max(tool.seq, seq + 1)
    }
  }
  const startMessage = (seq: number, scope: string): void => {
    releasedOpen.delete(scope)
    open.set(scope, seq)
    starts.set(scope, seq)
  }
  const stopMessage = (seq: number, scope: string): void => {
    const start = open.get(scope)
    if (start !== undefined) {
      const stopped = closed.get(scope)
      if (stopped) {
        stopped.push({ start, stop: seq })
      } else {
        closed.set(scope, [{ start, stop: seq }])
      }
    }
    open.delete(scope)
    releasedOpen.delete(scope)
  }
  const openToolCalls = (seq: number, frame: ClaudeRelayFrame): void => {
    const scope = scopeOf(frame)
    const start = starts.get(scope) ?? seq
    // The CLI sends one final frame per block, before the message's stop.
    for (const id of contentIds(frame, 'tool_use', 'id')) {
      tools.set(id, { seq: start, scope })
      toolsByScope.set(scope, (toolsByScope.get(scope) ?? new Set()).add(id))
    }
  }
  const returnToolCalls = (seq: number, frame: ClaudeRelayFrame): void => {
    for (const id of contentIds(frame, 'tool_result', 'tool_use_id')) {
      dropTool(id)
      // A foreground subagent ends with its launching call's result.
      if (!backgroundLaunches.has(id)) {
        ends.push({ seq, scope: subagentScope(frame, id), lift: false })
      }
    }
  }
  /** Follows which launching calls run in the background, and ends a subagent with its task. */
  const observeTask = (seq: number, frame: ClaudeRelayFrame): void => {
    const task = typeof frame.task_id === 'string' ? frame.task_id : null
    const call = typeof frame.tool_use_id === 'string' ? frame.tool_use_id : null
    if (frame.subtype === 'task_started') {
      if (task !== null && call !== null) {
        launchOf.set(task, call)
      }
      if (frame.is_backgrounded === true && call !== null) {
        backgroundLaunches.add(call)
      }
    } else if (frame.subtype === 'task_updated') {
      const launch = task === null ? undefined : launchOf.get(task)
      if (launch && isPlainRecord(frame.patch) && frame.patch.is_backgrounded === true) {
        backgroundLaunches.add(launch)
      }
    } else if (frame.subtype === 'task_notification') {
      // A subagent's end closes what it left open under its launching tool call; one naming no
      // call is found by its task, and otherwise closes nothing (never the root's stream).
      const launch = call || launchOf.get(task ?? '')
      launchOf.delete(task ?? '')
      if (launch) {
        backgroundLaunches.delete(launch)
        ends.push({ seq, scope: subagentScope(frame, launch), lift: false })
      }
    }
  }
  return {
    released: (seq) => {
      // The daemon dropped them through `seq`: they can't replay whole, so they hold nothing.
      for (const [scope, from] of open) {
        if (from <= seq) {
          releasedOpen.add(scope)
        }
      }
      for (const map of [open, starts]) {
        for (const [scope, from] of map) {
          if (from <= seq) {
            map.delete(scope)
          }
        }
      }
      for (const [id, tool] of tools) {
        if (tool.seq <= seq) {
          dropTool(id)
        }
      }
      for (const [scope, stopped] of closed) {
        const kept = stopped.filter(({ start }) => start > seq)
        if (kept.length === 0) {
          closed.delete(scope)
        } else {
          closed.set(scope, kept)
        }
      }
    },
    tookCut: () => {
      const took = cut || releasedOpen.size > 0
      cut = false
      return took
    },
    observe: (seq, line) => {
      const frame = mayMoveFloor(line) ? parseClaudeRelayFrame(line) : null
      if (!frame) {
        return
      }
      if (frame.type === 'result') {
        // A turn's end closes its own streams, even one the CLI never finished; a background
        // subagent's work goes on past it.
        ends.push({ seq, scope: scopeOf(frame), lift: frame.parent_tool_use_id == null })
      } else if (frame.type === 'system') {
        observeTask(seq, frame)
      } else if (frame.type === 'assistant') {
        openToolCalls(seq, frame)
      } else if (frame.type === 'user') {
        returnToolCalls(seq, frame)
      } else if (frame.type === 'stream_event' && isPlainRecord(frame.event)) {
        if (frame.event.type === 'message_start') {
          startMessage(seq, scopeOf(frame))
        } else if (frame.event.type === 'message_stop') {
          stopMessage(seq, scopeOf(frame))
        }
      }
    },
    // `through`: how far the reader took; without it a stopped message holds nothing.
    floor: (through?: number) => {
      endsThrough(through ?? Number.POSITIVE_INFINITY)
      const held: number[] = []
      for (const [scope, stopped] of closed) {
        // Stops come in order, so the reader passed a prefix; the oldest left holds the scope.
        const passed =
          through === undefined ? stopped.length : stopped.findIndex(({ stop }) => stop > through)
        if (passed === -1 || passed === stopped.length) {
          closed.delete(scope)
        } else {
          stopped.splice(0, passed)
          held.push(stopped[0].start)
        }
      }
      return open.size === 0 && tools.size === 0 && held.length === 0
        ? null
        : Math.min(...open.values(), ...held, ...[...tools.values()].map((tool) => tool.seq))
    }
  }
}
