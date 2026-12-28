// The Bound Project section a running bot chat should have (its Project's instructions file
// included), against the one its agent holds: a changed file reaches the chat on its next turn.

import { UNCERTAIN_BOT_PROJECT_KEY } from '../../runtime/agent-session/records/agent-session-instructions-receipt'
import { botTurnFingerprint as fingerprint } from '../soul-memory/bot-turn-memory-update'

const COPY = {
  section:
    '[Your Bound Project section, as it is now; this replaces any earlier one, its Project Instructions included.]',
  none: '[You are bound to no Orca project now; any earlier Bound Project section and its Project Instructions no longer apply.]'
}

/** A bot's Bound Project section now; null: it has none, undefined: nothing says what it is now. */
export type BotTurnBoundProject = (botId: string) => Promise<string | null | undefined>

export const NO_BOT_TURN_BOUND_PROJECT: BotTurnBoundProject = async () => undefined

/** Held by an agent whose section is no longer known: it matches no section, and unlike null it
 *  still gets a bot unbound since then told so. */
export const UNKNOWN_BOUND_PROJECT = UNCERTAIN_BOT_PROJECT_KEY

/** What an agent holds once a compaction, a rewind or a withdrawn send made `held` uncertain. */
export const uncertainBoundProject = (held: string | null): string | null =>
  held === null ? null : UNKNOWN_BOUND_PROJECT

/** The receipt key of a section a launch's prompt carried; a bot with none leaves no key. */
export const boundProjectKey = (section: string | null): string | undefined =>
  section === null ? undefined : fingerprint(section)

/** The replacement the agent still needs. `held` is the key of the section it has; null: unknown,
 *  or it never had one, so a bot bound to no project is told nothing. */
export function boundProjectUpdate(
  held: string | null,
  section: string | null | undefined
): { text: string; key: string } | null {
  if (section === undefined || (section === null && held === null)) {
    return null
  }
  const key = fingerprint(section)
  if (key === held) {
    return null
  }
  return { text: section === null ? COPY.none : `${COPY.section}\n\n${section}`, key }
}
