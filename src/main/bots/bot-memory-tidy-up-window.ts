// The chat window a tidy-up reads and how it ends: a pending replay keeps its own end, a fresh
// window runs to now, and a failed read keeps the watermark instead of skipping chats.
import type { Bot } from '../../shared/bot-types'
import type { TidyUpHistoryReads } from './bot-memory-tidy-up-reply'
import type { UnsettledBotSessions } from './bot-unsettled-sessions'
import { TIDY_UP_FAILURES, type BotTidyUpState, type TidyUpChat } from './bot-memory-tidy-up'
import { endTidyUp } from './bot-memory-tidy-up-progress'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
import {
  recordTidyUpEnd,
  settleLateTidyUpApply,
  type Applying,
  type Ended,
  type Run
} from './bot-memory-tidy-up-completion'

export type TidyUpWindow = {
  from: number
  until: number
  /** The chats a replay reads by session; absent on a fresh window. */
  pending?: BotTidyUpState['pendingChats']
  /** The pilot mode the window was selected under; absent only before a window is selected. */
  pilot?: boolean
}

/** A run at the addition limit leaves its chats pending: replay them from the first run's window
 *  (a paused draft keeps its own) until one reports complete coverage. A pilot run adds no facts,
 *  so it reads a fresh window instead of replaying a draft's pending chats. */
export function tidyUpWindow(
  at: BotTidyUpState,
  scanStart: number,
  startedAt: number,
  pilot: boolean
): TidyUpWindow {
  const resumeDraft = pilot ? undefined : at.pausedDraft
  const pending = resumeDraft ?? at.pendingChats
  return {
    from: resumeDraft?.from ?? scanStart,
    until: pending?.until ?? startedAt,
    pending,
    pilot
  }
}

/** A Tidy now that waited reads to now; a replay keeps its pending window's own end. */
export function throughWait(window: TidyUpWindow, now: number): TidyUpWindow {
  return window.pending ? window : { ...window, until: now }
}

/** The window a run reads once the marker read under its slot settles the mode: a flip while
 *  waiting re-selects that mode's window, and a Tidy now that waited reads to `waited`. */
export function settleTidyUpWindow(
  at: BotTidyUpState,
  window: TidyUpWindow,
  scanStart: number,
  startedAt: number,
  pilot: boolean,
  waited: number | null
): TidyUpWindow {
  const settled = window.pilot === pilot ? window : tidyUpWindow(at, scanStart, startedAt, pilot)
  return waited === null ? settled : throughWait(settled, waited)
}

/** The window's chats; null when they could not be read, so the watermark stays for a later run. */
export function readTidyUpChats(
  deps: Pick<BotTidyUpRunnerDeps, 'newChats'>,
  bot: Bot,
  window: TidyUpWindow
): Promise<(TidyUpChat & { sessionId: string })[] | null> {
  const { from, until, pending } = window
  return deps.newChats(bot, from, until, pending?.sessionIds).catch((error: unknown) => {
    console.warn('[bots] tidy-up could not read its chats', error)
    return null
  })
}

/** End every run a restart cut off: recorded without an end, by a process that is not this one. */
export function closeCutOffTidyUps(
  abandoned: readonly { botId: string; sessionId: string }[],
  now: number,
  change: (botId: string, next: (state: BotTidyUpState) => BotTidyUpState) => void
): void {
  for (const { botId, sessionId } of abandoned) {
    const cutOff = { error: TIDY_UP_FAILURES.unfinished, alerted: false }
    change(botId, (state) => endTidyUp(state, sessionId, now, cutOff))
  }
}

type Teardown = {
  deps: BotTidyUpRunnerDeps
  change: (botId: string, next: (state: BotTidyUpState) => BotTidyUpState) => void
  run: Run
  ended: Ended
  applied: Parameters<typeof recordTidyUpEnd>[3]
  historyRows: Parameters<typeof recordTidyUpEnd>[4]
  history: TidyUpHistoryReads
  deferred: boolean
  begun: boolean
  unsettled: Pick<UnsettledBotSessions, 'finish'>
  slots: { drop: (botId: string) => void }
  applying: Applying | undefined
  readAt: number
  sessionIds: string[]
  scan: { from: number; until: number }
  replay: { prior: BotTidyUpState; pilot: boolean } | null
  ownSessions: Set<string>
}

/** After a run, however it ended: record it, free its slot, and hand a late apply to its reconcile. */
export function tearDownTidyUp(state: Teardown): void {
  const { deps, run, ended, applied, historyRows, history, begun } = state
  const { deferred, unsettled, slots, applying, readAt, sessionIds } = state
  const { scan, replay, ownSessions } = state
  const { bot, sessionId } = run
  const { sessions, turnRunning } = deps
  if (deferred || !begun || !recordTidyUpEnd(deps, run, ended, applied, historyRows)) {
    void sessions.release(sessionId)
  } else {
    unsettled.finish(bot.id, sessionId, turnRunning, sessions.release)
  }
  if (applying && 'error' in ended) {
    void settleLateTidyUpApply(deps, {
      run,
      applying,
      readAt,
      sessionIds,
      scan,
      replay,
      failure: ended.error,
      history,
      drop: () => slots.drop(bot.id)
    }).catch((error: unknown) => console.warn('[bots] could not reconcile a late Tidy-up', error))
  } else {
    slots.drop(bot.id)
  }
  ownSessions.delete(sessionId)
}

export type TearDown = Parameters<typeof tearDownTidyUp>[0]
