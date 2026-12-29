// A tidy-up conversation's start and reply, and the History link for its result.
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import type { Bot } from '#shared/bot-types'
import {
  type BackgroundRunWatch,
  awaitRunEnd,
  type RunGate,
  type RunStart,
  startWithinLimit,
  turnFailed,
  withLimit
} from '../automations/bot-background-run'
import type { LookUsageLimit } from '../automations/bot-background-run-history'
import type { BotMemoryRecord } from './bot-memory-record'
import { TIDY_UP_FAILURES, TIDY_UP_RUN_LIMIT_MS } from './bot-memory-tidy-up'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
import { refuseWhileHostShutsDown } from './bot-tidy-up-slots'

export type TidyUpFailed = {
  error: string
  alerted: boolean
  asleep?: boolean
  usageLimited?: LookUsageLimit
}

const USAGE_LIMIT_READ_LIMIT_MS = 10_000

export function startTidyUpTurn(
  watch: BackgroundRunWatch,
  deps: Pick<BotTidyUpRunnerDeps, 'watchTurns' | 'sessions' | 'stopTurn'>,
  gate: RunGate,
  bot: Bot,
  sessionId: string,
  prompt: string
): RunStart {
  return startWithinLimit(
    watch,
    {
      setup: () => deps.watchTurns(),
      start: async () => {
        await gate.beforeFirstMessage()
        refuseWhileHostShutsDown()
        const send = await deps.sessions.startConversation(bot, {
          sessionId,
          text: prompt,
          // The whole Tidy-up prompt is quoted data (the bot's memory and chats), never a command.
          run: { quoted: [[0, prompt.length]] },
          beforeFirstMessage: gate.beforeFirstMessage,
          beforeDelivery: gate.beforeDelivery,
          title: 'Tidy-up',
          actsFor: { actsFor: [...OWNER_ACTS_FOR] }
        })
        gate.afterStart()
        return send
      },
      stopTurn: () => deps.stopTurn(sessionId)
    },
    TIDY_UP_RUN_LIMIT_MS
  )
}

export async function tidyUpReply(
  watch: BackgroundRunWatch,
  host: Parameters<typeof awaitRunEnd>[1] & Pick<BotTidyUpRunnerDeps, 'usageLimitOf'>,
  sessionId: string,
  start: RunStart
): Promise<{ text: string } | TidyUpFailed> {
  const ended = await awaitRunEnd(watch, host, sessionId, start)
  if (ended !== 'timed_out' && 'outcome' in ended && ended.outcome === 'success') {
    return { text: ended.message }
  }
  if (ended === 'timed_out') {
    return { error: TIDY_UP_FAILURES.timedOut, alerted: false }
  }
  const failed = turnFailed(ended)
  const limit = failed
    ? await withLimit(
        host.usageLimitOf(sessionId).catch(() => null),
        USAGE_LIMIT_READ_LIMIT_MS
      )
    : null
  return {
    error: TIDY_UP_FAILURES.unfinished,
    alerted: failed,
    ...(limit && limit !== 'timed_out' ? { usageLimited: limit } : {})
  }
}

/** An outstanding read keeps ownership after its deadline. Later summaries skip the optional
 * Undo link until it settles, avoiding extra reactions on History's coalesced promise. */
export class TidyUpHistoryReads {
  private readonly reading = new Set<string>()

  constructor(private readonly history: BotMemoryRecord['history']) {}

  async read(botId: string): ReturnType<BotMemoryRecord['history']> {
    if (this.reading.has(botId)) {
      return []
    }
    this.reading.add(botId)
    const pending = Promise.resolve()
      .then(() => this.history(botId))
      .catch(() => [])
      .finally(() => this.reading.delete(botId))
    const rows = await withLimit(pending, 10_000)
    return rows === 'timed_out' ? [] : rows
  }
}
