import type { Bot } from '../../shared/bot-types'
import type { BotMemoryHistoryRow } from '../../shared/bots/bot-memory-history'
import { botTidyUp, tidyUpChangeCount } from '../../shared/bots/bot-tidy-up'
import type { applyTidyUpDraft } from './bot-memory-tidy-up-apply'
import { tidyUpFailureIsQuiet, tidyUpFailureLimitReached } from './bot-memory-tidy-up-failures'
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
import { TidyUpReads } from './bot-tidy-up-slots'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'

export type Run = { bot: Bot; sessionId: string; startedAt: number; chatCount: number }
export type Applying = ReturnType<typeof applyTidyUpDraft>
export type Ended = TidyUpFailed | { through: number }
export const TIDY_UP_ASLEEP: TidyUpFailed = {
  error: TIDY_UP_FAILURES.asleep,
  alerted: false,
  asleep: true
}
const TIDY_UP_APPLY_LIMIT_MS = 60_000

export function tidyUpCurrentBot(
  deps: Pick<BotTidyUpRunnerDeps, 'bots'>,
  botId: string,
  waitingNow: boolean,
  owesRun: (entry: Bot) => boolean,
  idle: (entry: Bot) => boolean
): Bot | null {
  const entry = deps.bots().find((candidate) => candidate.id === botId)
  return entry && !isHostShuttingDown() && (waitingNow ? idle(entry) : owesRun(entry))
    ? entry
    : null
}

export async function applyTidyUpReply(
  deps: Pick<BotTidyUpRunnerDeps, 'power' | 'memory' | 'fs' | 'salvage'> & {
    mayApply: () => boolean
    onWritesBegan?: () => void
  },
  apply: ReturnType<typeof tidyUpFormat>['apply'],
  run: { botId: string; folder: string; reply: string }
): Promise<{ outcome: Awaited<Applying>; pending?: Applying }> {
  const clock = new TidyUpReads(deps.power, TIDY_UP_APPLY_LIMIT_MS, 'tidy-up apply timed out')
  let applying: Applying | undefined
  try {
    applying = apply(deps, { ...run, signal: clock.signal })
    return { outcome: await clock.read(applying) }
  } catch (error) {
    const timedOut = clock.timedOut()
    console.warn('[bots] tidy-up could not apply its reply', error)
    return {
      outcome: {
        error: timedOut ? TIDY_UP_FAILURES.timedOut : TIDY_UP_FAILURES.notApplied,
        alerted: false
      },
      pending: timedOut ? applying : undefined
    }
  } finally {
    clock.end()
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

export async function settleLateTidyUpApply(
  deps: Pick<BotTidyUpRunnerDeps, 'store' | 'bots' | 'now' | 'noteTidied' | 'turnOff'>,
  pending: {
    run: Run
    applying: Applying
    readAt: number
    failure: string
    history: TidyUpHistoryReads
    drop: () => void
  }
): Promise<void> {
  const { run, applying, readAt, failure, history, drop } = pending
  let error: string | undefined = failure
  try {
    const applied = await applying.catch(() => null)
    if (applied && !('error' in applied) && deps.bots().some((bot) => bot.id === run.bot.id)) {
      const rows = await history.read(run.bot.id)
      recordTidyUpEnd(deps, run, applyOutcome(applied, readAt), applied, rows, true)
      error = applied.opsFailed
    }
  } finally {
    drop()
  }
  if (error) {
    await turnOffFailedTidyUp(deps, run.bot.id, error)
  }
}

function tidyUpStillNeedsAutoOff(deps: Pick<BotTidyUpRunnerDeps, 'store'>, bot: Bot): boolean {
  return botTidyUp(bot).on && tidyUpFailureLimitReached(tidyUpState(deps.store.get(bot.id)), bot)
}

export async function turnOffFailedTidyUp(
  deps: Pick<BotTidyUpRunnerDeps, 'bots' | 'store' | 'turnOff'>,
  botId: string,
  error: string
): Promise<void> {
  const bot = deps.bots().find((entry) => entry.id === botId)
  if (!bot || !tidyUpStillNeedsAutoOff(deps, bot)) {
    return
  }
  await deps
    .turnOff(bot, error, (current) => tidyUpStillNeedsAutoOff(deps, current))
    .catch((err: unknown) => {
      console.warn('[bots] could not turn off a failing Tidy-up', err)
    })
}
