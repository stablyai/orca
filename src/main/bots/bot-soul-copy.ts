// The agent's copy of a bot's SOUL.md and the file on disk: the fingerprint Orca keeps is what the
// agent last saw, so a file that moved past it was written by someone else — setup came another
// way, and first run ends there so its rules never make the bot replace that file.
import type { BotFirstRun } from './bot-turn-context-types'
import { botSoulUpdateText, botTurnFingerprint as fingerprint } from './bot-turn-memory-update'

/** A host with no first run of its own: no rules, and nothing to end. */
export const NO_BOT_FIRST_RUN: BotFirstRun = {
  rules: () => null,
  endedOutside: async () => {},
  ownerTurnEnded: async () => {}
}

/** What a turn tells the agent about the bot's SOUL.md: the first-run rules — null once the bot is
 *  out of first run there, or once its file was set up outside that chat — and the notice for a
 *  file the agent has not seen, with the fingerprint to record once that notice lands.
 *  A file that could not be read proves nothing, so neither a notice nor an end comes from it. */
export async function soulTurnFor(
  firstRun: BotFirstRun,
  entry: { botId: string; soul: string | null },
  sessionId: string,
  files: { soul: string | null; soulGone?: boolean }
): Promise<{ rules: string | null; soul: { text: string; fingerprint: string } | null }> {
  const rules = firstRun.rules(entry.botId, sessionId)
  if (files.soul === null && !files.soulGone) {
    return { rules, soul: null }
  }
  const soul = fingerprint(files.soul)
  if (entry.soul !== null && soul === entry.soul) {
    return { rules, soul: null }
  }
  const notice = { text: botSoulUpdateText(files.soul), fingerprint: soul }
  if (entry.soul !== null && rules !== null) {
    // The file moved past the agent's copy: someone else wrote it, so setup came another way and
    // first run ends here — its rules would have the bot replace that file.
    await firstRun.endedOutside(entry.botId, sessionId)
    return { rules: null, soul: notice }
  }
  // The agent never got the file, or its first run is over: it hears of the file now.
  return { rules, soul: notice }
}
