// Tidy-up runs recorded without an end that this process never started: a restart cut them off.
import type { Bot } from '../../../shared/bot-types'
import { tidyUpState } from './bot-memory-tidy-up'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'

export function abandonedTidyUps(
  bots: readonly Bot[],
  store: BotTidyUpRunnerDeps['store'],
  ownSessions: ReadonlySet<string>
): { botId: string; sessionId: string }[] {
  return bots.flatMap((bot) =>
    tidyUpState(store.get(bot.id))
      .runs.filter((run) => run.endedAt === undefined && !ownSessions.has(run.sessionId))
      .map((run) => ({ botId: bot.id, sessionId: run.sessionId }))
  )
}
