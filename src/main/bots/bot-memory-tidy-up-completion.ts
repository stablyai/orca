import type { Bot } from '../../shared/bot-types'
import type { BotMemoryHistoryRow } from '../../shared/bots/bot-memory-history'
import { tidyUpChangeCount } from '../../shared/bots/bot-tidy-up'
import { failedLooksInARow, LOOK_FAILURES_TO_TURN_OFF } from './bot-look-around-failures'
import type { applyTidyUpDraft } from './bot-memory-tidy-up-apply'
import { tidyUpFailureIsQuiet, tidyUpRunsSinceOn } from './bot-memory-tidy-up-failures'
import type { tidyUpFormat } from './bot-memory-tidy-up-format'
import type { TidyUpFailed, TidyUpHistoryReads } from './bot-memory-tidy-up-reply'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
import {
  endTidyUp,
  TIDY_UP_FAILURES,
  type TidyUpApplied,
  tidyUpRunSummary,
  tidyUpState
} from './bot-memory-tidy-up'
import { TIDY_UP_CONCURRENCY, TidyUpReads } from './bot-tidy-up-slots'

export type Run = { bot: Bot; sessionId: string; startedAt: number; chatCount: number }
export type Applying = ReturnType<typeof applyTidyUpDraft>
export type Ended = TidyUpFailed | { through: number }
export const TIDY_UP_ASLEEP: TidyUpFailed = {
  error: TIDY_UP_FAILURES.asleep,
  alerted: false,
  asleep: true
}
const TIDY_UP_APPLY_LIMIT_MS = 60_000
/** Host-wide ceiling on admitted applies, active and timed-out combined: leaves room for active
 *  permits while keeping stalled disk I/O bounded across bot churn. */
export const MAX_PENDING_TIDY_UP_APPLIES = TIDY_UP_CONCURRENCY * 2

export type PendingApply = {
  abort: () => void
  forgotten: boolean
  settled: boolean
  outcome: Awaited<Applying> | null
  reconcile: ((applied: Awaited<Applying> | null, drop: () => void) => Promise<void>) | null
  releaseHold: (() => void) | null
}

/** Bounds admitted Tidy-up applies host-wide and retires per-bot holds and reconciliation state on
 *  settlement or bot removal while letting surviving in-flight writes reconcile late. */
export class TidyUpApplies {
  private inFlight = 0
  private warnedSaturated = false
  private readonly byBot = new Map<string, PendingApply>()

  async run(
    deps: Pick<BotTidyUpRunnerDeps, 'power' | 'memory' | 'fs' | 'salvage'>,
    apply: ReturnType<typeof tidyUpFormat>['apply'],
    run: { botId: string; folder: string; reply: string }
  ): Promise<{ outcome: Awaited<Applying>; pending?: PendingApply }> {
    if (this.inFlight >= MAX_PENDING_TIDY_UP_APPLIES) {
      if (!this.warnedSaturated) {
        this.warnedSaturated = true
        console.warn('[bots] tidy-up apply admission saturated; skipping stalled disk write')
      }
      return { outcome: { error: TIDY_UP_FAILURES.notApplied, alerted: false } }
    }
    const clock = new TidyUpReads(deps.power, TIDY_UP_APPLY_LIMIT_MS, 'tidy-up apply timed out')
    const entry: PendingApply = {
      abort: () => clock.abort('tidy-up apply cancelled'),
      forgotten: false,
      settled: false,
      outcome: null,
      reconcile: null,
      releaseHold: null
    }
    const finish = (outcome: Awaited<Applying> | null, keepOutcome: boolean): void => {
      if (entry.settled) {
        return
      }
      entry.settled = true
      if (keepOutcome && !entry.forgotten) {
        entry.outcome = outcome
      }
      this.inFlight -= 1
      if (this.inFlight < MAX_PENDING_TIDY_UP_APPLIES) {
        this.warnedSaturated = false
      }
      if (this.byBot.get(run.botId) === entry) {
        this.byBot.delete(run.botId)
      }
    }
    this.inFlight += 1
    this.byBot.set(run.botId, entry)
    let applying: Applying | undefined
    try {
      applying = apply(deps, { ...run, signal: clock.signal })
      void applying
        .catch(() => null)
        .then((result) => {
          finish(result, !entry.reconcile)
          if (entry.reconcile || entry.releaseHold) {
            return this.runLate(entry, result)
          }
          return undefined
        })
      const outcome = await clock.read(applying)
      finish(outcome, false)
      entry.outcome = null
      return { outcome }
    } catch (error) {
      const timedOut = clock.timedOut()
      if (!applying || !clock.signal.aborted) {
        finish(null, false)
      }
      if (!entry.forgotten) {
        console.warn('[bots] tidy-up could not apply its reply', error)
      }
      const pending = timedOut && !entry.forgotten ? entry : undefined
      if (!pending) {
        entry.outcome = null
      }
      return {
        outcome: {
          error:
            timedOut || entry.forgotten ? TIDY_UP_FAILURES.unfinished : TIDY_UP_FAILURES.notApplied,
          alerted: false
        },
        pending
      }
    } finally {
      clock.end()
    }
  }

  settleLate(
    deps: Pick<BotTidyUpRunnerDeps, 'store' | 'bots' | 'now' | 'noteTidied' | 'turnOff'>,
    pending: {
      run: Run
      entry: PendingApply
      readAt: number
      failure: string
      history: TidyUpHistoryReads
      drop: () => void
    }
  ): void {
    const { run, entry, readAt, failure, history, drop } = pending
    if (entry.forgotten) {
      drop()
      return
    }
    entry.reconcile = async (applied, dropOnce) => {
      let error: string | undefined = failure
      try {
        if (
          !entry.forgotten &&
          applied &&
          !('error' in applied) &&
          deps.bots().some((bot) => bot.id === run.bot.id)
        ) {
          const rows = await history.read(run.bot.id)
          if (!entry.forgotten && deps.bots().some((bot) => bot.id === run.bot.id)) {
            recordTidyUpEnd(deps, run, applyOutcome(applied, readAt), applied, rows, true)
            error = applied.opsFailed
          } else {
            error = undefined
          }
        }
      } finally {
        dropOnce()
      }
      if (error && !entry.forgotten) {
        await turnOffFailedTidyUp(deps, run.bot.id, error)
      }
    }
    entry.releaseHold = drop
    if (entry.settled) {
      const outcome = entry.outcome
      entry.outcome = null
      void this.runLate(entry, outcome)
    }
  }

  private async runLate(entry: PendingApply, applied: Awaited<Applying> | null): Promise<void> {
    const reconcile = entry.reconcile
    entry.reconcile = null
    entry.outcome = null
    const dropOnce = (): void => {
      const release = entry.releaseHold
      entry.releaseHold = null
      release?.()
    }
    if (!reconcile) {
      dropOnce()
      return
    }
    await reconcile(applied, dropOnce).catch((error: unknown) => {
      console.warn('[bots] could not reconcile a late Tidy-up', error)
    })
  }

  forget(botId: string): void {
    const entry = this.byBot.get(botId)
    if (!entry) {
      return
    }
    this.byBot.delete(botId)
    entry.forgotten = true
    entry.reconcile = null
    entry.outcome = null
    const releaseHold = entry.releaseHold
    entry.releaseHold = null
    entry.abort()
    releaseHold?.()
  }
}

export function applyOutcome(outcome: Awaited<Applying>, readAt: number): Ended {
  if ('error' in outcome) {
    return outcome
  }
  return outcome.opsFailed ? { error: outcome.opsFailed, alerted: false } : { through: readAt }
}

export function recordTidyUpEnd(
  deps: Pick<BotTidyUpRunnerDeps, 'store' | 'bots' | 'now' | 'noteTidied'>,
  run: Run,
  ended: Ended,
  applied: TidyUpApplied | null,
  historyRows: BotMemoryHistoryRow[],
  reconcile = false
): boolean {
  const { bot, sessionId, startedAt, chatCount } = run
  const now = deps.now()
  const summary =
    applied && tidyUpRunSummary(historyRows, applied, { startedAt, chats: chatCount, now })
  const recorded = deps.store.update(bot.id, (state) => {
    let tidyUp = tidyUpState(state)
    if (!tidyUp.runs.some((entry) => entry.sessionId === sessionId)) {
      return { state, result: false }
    }
    if (reconcile) {
      tidyUp = {
        ...tidyUp,
        runs: tidyUp.runs.map((entry) => {
          if (entry.sessionId !== sessionId) {
            return entry
          }
          const {
            endedAt: _end,
            error: _error,
            alerted: _alerted,
            asleep: _asleep,
            ...start
          } = entry
          return start
        })
      }
    }
    const quiet =
      'error' in ended &&
      ended.alerted &&
      tidyUpFailureIsQuiet(
        tidyUp,
        deps.bots().find((entry) => entry.id === bot.id) ?? bot,
        sessionId
      )
    const ending = quiet ? { ...ended, alerted: false } : ended
    const closed = endTidyUp(tidyUp, sessionId, now, ending)
    const { firstFrom: _firstFrom, ...onward } = closed
    const next = 'through' in ending ? onward : closed
    return {
      state: { ...state, tidyUp: summary ? { ...next, last: summary } : next },
      result: true
    }
  })
  if (summary && recorded) {
    deps.noteTidied(bot, { botId: bot.id, changes: tidyUpChangeCount(summary) })
  }
  return recorded
}

export async function turnOffFailedTidyUp(
  deps: Pick<BotTidyUpRunnerDeps, 'bots' | 'store' | 'turnOff'>,
  botId: string,
  error: string
): Promise<void> {
  const bot = deps.bots().find((entry) => entry.id === botId)
  if (
    bot &&
    failedLooksInARow(tidyUpRunsSinceOn(tidyUpState(deps.store.get(botId)), bot)) >=
      LOOK_FAILURES_TO_TURN_OFF
  ) {
    await deps.turnOff(bot, error).catch((err: unknown) => {
      console.warn('[bots] could not turn off a failing Tidy-up', err)
    })
  }
}
