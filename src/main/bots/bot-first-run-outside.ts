// First run's rules ask a new bot to write its SOUL.md; a copy the agent can't know changed outside
// the first-run chat ends first run instead, so its rules never make the bot replace that file.
import type { BotFirstRun } from './bot-turn-context-types'

/** A host with no first run of its own: no rules, and nothing to end. */
export const NO_BOT_FIRST_RUN: BotFirstRun = {
  rules: () => null,
  endedOutside: () => {},
  ownerTurnEnded: () => {}
}

/** The first-run rules for the next turn — null once the session's bot is out of first run, or once
 *  its SOUL.md moved past what the agent last saw, which ends first run there as outside setup.
 *  `soul` is the file's fingerprint now; null `entry.soul` (the agent's copy unknown) can't end it. */
export function firstRunRulesForTurn(
  firstRun: BotFirstRun,
  entry: { botId: string; soul: string | null },
  sessionId: string,
  soul: string
): string | null {
  const rules = firstRun.rules(entry.botId, sessionId)
  if (rules === null || entry.soul === null || entry.soul === soul) {
    return rules
  }
  firstRun.endedOutside(entry.botId, sessionId)
  return null
}
