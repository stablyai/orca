import type { BotSharedLessonCatalogEntry } from '#shared/bots/lessons/bot-shared-lesson'
import {
  botSharedLessonsCatalogRevision,
  formatBotSharedLessonsCatalog
} from '#shared/bots/lessons/bot-shared-lesson-catalog'
import { botTurnFingerprint as fingerprint } from '../soul-memory/bot-turn-memory-update'

const COPY = {
  updated:
    '[Orca: your approved shared lessons changed; this replaces any earlier list. Re-read any updated lesson on demand when relevant.]',
  cleared:
    '[Orca: you have no approved shared lessons now; any earlier list of them no longer applies.]'
}

export type BotTurnSharedLessons = {
  listApprovedForBot: (botId: string) => Promise<readonly BotSharedLessonCatalogEntry[]>
}

export const NO_BOT_TURN_SHARED_LESSONS: BotTurnSharedLessons = {
  listApprovedForBot: async () => []
}

export type BotTurnSharedLessonsState = {
  /** Fingerprint of the shared lessons revision currently held by the agent; null means unknown. */
  sharedLessons: string | null
  /** Fingerprint rendered into the launch prompt, which survives compaction. */
  launchedSharedLessons: string | null
}

export function initialSharedLessonsState(): BotTurnSharedLessonsState {
  const empty = fingerprint(null)
  return { sharedLessons: empty, launchedSharedLessons: empty }
}

export function launchedSharedLessons(
  revision: string | null,
  delivered: boolean
): BotTurnSharedLessonsState {
  const key = delivered ? fingerprint(revision) : null
  return { sharedLessons: key, launchedSharedLessons: key }
}

export function sharedLessonsAfterCompaction(entry: BotTurnSharedLessonsState): string | null {
  return entry.sharedLessons === entry.launchedSharedLessons ? entry.sharedLessons : null
}

/**
 * Computes the compact shared-lessons catalog update for a turn, or null if unchanged.
 * Emits zero text when the bot has 0 approved lessons and previously held 0.
 * Never includes full lesson bodies.
 */
export function sharedLessonsTurnUpdate(
  entry: BotTurnSharedLessonsState,
  lessons: readonly BotSharedLessonCatalogEntry[] | null,
  cliCommand = 'orca'
): { text: string; sharedLessons: string } | null {
  if (lessons === null) {
    return null
  }
  const revision = botSharedLessonsCatalogRevision(lessons, cliCommand)
  const key = fingerprint(revision)
  if (key === entry.sharedLessons) {
    return null
  }
  const catalog = formatBotSharedLessonsCatalog(lessons, cliCommand)
  return {
    text: catalog ? `${COPY.updated}\n\n${catalog}` : COPY.cleared,
    sharedLessons: key
  }
}
