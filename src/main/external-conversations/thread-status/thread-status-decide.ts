// What a bot thread's status lines do next, from its fact, its workers' latest read and the clock:
// nothing, stop quietly, or post one line. Pure, so every row is pinned by a test.
import { tuiAgentDisplayName } from '../../../shared/agent-launch/catalog/tui-agent-display-names'
import type { ThreadStatusFact } from '../../../shared/connectors/external-conversation-link'
import type { ConversationWorkerView } from '../external-conversation-workers'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/** Quiet time before each line, backing off: the first after 30 minutes, then 60, then every 120. */
export const THREAD_STATUS_DUE_MS = [30 * MINUTE_MS, 60 * MINUTE_MS, 120 * MINUTE_MS] as const
/** Lines stop this long after the pane's latest heard turn end. */
export const THREAD_STATUS_MAX_MS = 6 * HOUR_MS
/** Lines one thread may get in a UTC day, its stop line included. */
export const THREAD_STATUS_DAY_CAP = 12
// Past this, a run that could neither read its workers nor post its stop line ends quietly.
const STUCK_GRACE_MS = 30 * MINUTE_MS

export const THREAD_STATUS_WORKING_LINE = (elapsed: string): string =>
  `Still working on this (${elapsed}).`
export const THREAD_STATUS_IDLE_LINE = (elapsed: string): string =>
  `Still open (${elapsed}), but nothing is running on it right now. Reply here to ask where it stands.`
export const THREAD_STATUS_STOP_LINE =
  'Pausing these automatic updates for now. Reply here to ask where it stands.'
export const THREAD_STATUS_LIMIT_IDLE_LINE = (elapsed: string, limit: string): string =>
  `Still open (${elapsed}). ${limit}`
export const THREAD_STATUS_LIMIT_STOP_LINE = (limit: string): string =>
  `Pausing these automatic updates for now. ${limit}`

export type ThreadStatusView = Pick<ConversationWorkerView, 'activity' | 'open' | 'helpersRunning'>

/** A chat's usage limit as its agent reported it; `limitedAccount` once it moved to an account
 *  itself out of quota. */
export type ThreadStatusCut = { agent: string; resetsAt: number; limitedAccount?: string }

/** The usage limit a line names, and the time zone its reset is told in. */
export type ThreadStatusLimit = { agent: string; resetsAt: number; timeZone: string }

/** Only idle workers with nothing under them can be waiting on a usage limit. */
export function threadStatusLimitMayHold(view: ThreadStatusView): boolean {
  return view.activity === 'idle' && !view.helpersRunning
}

/** A reset still ahead and on the account that hit it: a switch's stand-in for an unknown reset is
 *  past or on a moved account. */
export function threadStatusCutUsable(
  cut: ThreadStatusCut | null,
  now: number
): cut is ThreadStatusCut {
  return !!cut && cut.resetsAt > now && cut.limitedAccount === undefined
}

/**
 * The usage limit idle workers wait on, if any: the thread's own chat's, else the soonest of its
 * running workers' when every one of them reported one.
 */
export function threadStatusLimit(
  view: ThreadStatusView,
  bot: ThreadStatusCut | null,
  workers: readonly (ThreadStatusCut | null)[],
  now: number
): ThreadStatusCut | null {
  if (!threadStatusLimitMayHold(view)) {
    return null
  }
  const usable = (cut: ThreadStatusCut | null): cut is ThreadStatusCut =>
    threadStatusCutUsable(cut, now)
  return usable(bot)
    ? bot
    : workers.length > 0 && workers.every(usable)
      ? workers.reduce((a, b) =>
          b.resetsAt < a.resetsAt || (b.resetsAt === a.resetsAt && b.agent < a.agent) ? b : a
        )
      : null
}

/** `Claude reported a usage limit that resets Dec 5, 2:00 AM PST.` */
export function threadStatusLimitText({ agent, resetsAt, timeZone }: ThreadStatusLimit): string {
  const name = tuiAgentDisplayName(agent) ?? agent
  // Date and time apart, with plain spaces: ICU versions join and space them differently.
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', { ...options, timeZone }).format(resetsAt).replace(/\s/g, ' ')
  const day = part({ month: 'short', day: 'numeric' })
  const time = part({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
  return `${name} reported a usage limit that resets ${day}, ${time}.`
}

export type ThreadStatusInput = {
  now: number
  /** A Slack bot thread or DM that isn't muted, blocked or its bot's refused. */
  eligible: boolean
  fact: ThreadStatusFact | undefined
  /** Undefined before the pane's first read since a start or reconnect. */
  view: ThreadStatusView | undefined
  /** Something the thread will see first is still on its way (§4.6). */
  held: boolean
  /** The saved line may already be in the thread, with no answer seen for it. */
  pendingMayHavePosted?: boolean
  /** What `threadStatusLimit` found for this view now. */
  limit?: ThreadStatusLimit | null
}

export type ThreadStatusDecision =
  | { kind: 'wait' }
  | { kind: 'disarm' }
  | { kind: 'post'; text: string; stop: boolean }

const WAIT: ThreadStatusDecision = { kind: 'wait' }
const DISARM: ThreadStatusDecision = { kind: 'disarm' }

export function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10)
}

/** Whether a turn end may start a run: the day's lines leave room for an update and the stop line. */
export function mayArm(fact: ThreadStatusFact | undefined, now: number): boolean {
  return !fact || linesToday(fact, now) < THREAD_STATUS_DAY_CAP - 1
}

/** Lines posted today, by the fact's day. */
export function linesToday(fact: ThreadStatusFact, now: number): number {
  return fact.day === utcDay(now) ? fact.dayCount : 0
}

export function decideThreadStatus({
  now,
  eligible,
  fact,
  view,
  held,
  pendingMayHavePosted,
  limit = null
}: ThreadStatusInput): ThreadStatusDecision {
  const armed = fact?.armed
  if (!fact || !armed) {
    return WAIT
  }
  if (!eligible || now - armed.turnEndAt >= THREAD_STATUS_MAX_MS + STUCK_GRACE_MS) {
    return DISARM
  }
  if (view === undefined) {
    return WAIT
  }
  if (view.activity === 'none') {
    return DISARM
  }
  // A run that posted no update ends without saying it stops them; one that may have posted has.
  const stop: ThreadStatusDecision =
    !armed.lines && !(pendingMayHavePosted && fact.pending)
      ? DISARM
      : held
        ? WAIT
        : { kind: 'post', text: threadStatusStopLine(limit), stop: true }
  if (!view.open || now - armed.turnEndAt >= THREAD_STATUS_MAX_MS) {
    return stop
  }
  if (held || now - armed.lastLineAt < THREAD_STATUS_DUE_MS[armed.dueStep]) {
    return WAIT
  }
  // The day's last line is the stop line, posted when the next update would be.
  if (linesToday(fact, now) >= THREAD_STATUS_DAY_CAP - 1) {
    return stop
  }
  return { kind: 'post', text: threadStatusUpdate(view, now - armed.at, limit), stop: false }
}

function threadStatusStopLine(limit: ThreadStatusLimit | null): string {
  return limit
    ? THREAD_STATUS_LIMIT_STOP_LINE(threadStatusLimitText(limit))
    : THREAD_STATUS_STOP_LINE
}

/** The update for workers in this state, `elapsedMs` into the run. */
export function threadStatusUpdate(
  view: ThreadStatusView,
  elapsedMs: number,
  limit: ThreadStatusLimit | null = null
): string {
  const elapsed = threadStatusElapsed(elapsedMs)
  if (view.activity !== 'idle' || view.helpersRunning) {
    return THREAD_STATUS_WORKING_LINE(elapsed)
  }
  return limit
    ? THREAD_STATUS_LIMIT_IDLE_LINE(elapsed, threadStatusLimitText(limit))
    : THREAD_STATUS_IDLE_LINE(elapsed)
}

/** `35 min`, `1 h 30 min`, `5 h`. */
export function threadStatusElapsed(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / MINUTE_MS))
  if (minutes < 60) {
    return `${minutes} min`
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}
