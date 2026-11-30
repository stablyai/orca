// The agent's copy of a bot's SOUL.md and the file on disk: the fingerprint Orca keeps is what the
// agent last saw, so a file that moved past it was written by someone else — setup came another
// way, and first run ends there so its rules never make the bot replace that file.
import type { BotFirstRun } from './bot-turn-context-types'
import { botSoulUpdateText, botTurnFingerprint as fingerprint } from './bot-turn-memory-update'

/** A host with no first run of its own: no rules, and nothing to end. */
export const NO_BOT_FIRST_RUN: BotFirstRun = {
  rules: () => null,
  endedOutside: () => {},
  ownerTurnEnded: () => {}
}

/** What a turn tells the agent about the bot's SOUL.md: the first-run rules — null once the bot is
 *  out of first run there, or once its file was set up outside that chat — and the notice for a
 *  file the agent has not seen, with the fingerprint to record once that notice lands. */
export function soulTurnFor(
  firstRun: BotFirstRun,
  entry: { botId: string; soul: string | null },
  sessionId: string,
  file: string | null
): { rules: string | null; soul: { text: string; fingerprint: string } | null } {
  const soul = fingerprint(file)
  const rules = firstRun.rules(entry.botId, sessionId)
  if (rules !== null && entry.soul !== null && entry.soul !== soul) {
    firstRun.endedOutside(entry.botId, sessionId)
    return { rules: null, soul: { text: botSoulUpdateText(file), fingerprint: soul } }
  }
  return {
    rules,
    soul: soul !== entry.soul ? { text: botSoulUpdateText(file), fingerprint: soul } : null
  }
}
