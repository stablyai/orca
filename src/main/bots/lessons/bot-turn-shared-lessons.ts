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

export const EMPTY_SHARED_LESSONS_KEY = fingerprint(null)

export type BotTurnSharedLessonsState = {
  /** Fingerprint of the shared lessons revision currently held by the agent; null means unknown. */
  sharedLessons: string | null
  /** Fingerprint rendered into the launch prompt, which survives compaction. */
  launchedSharedLessons: string | null
}

function initialSharedLessonsState(): BotTurnSharedLessonsState {
  return {
    sharedLessons: EMPTY_SHARED_LESSONS_KEY,
    launchedSharedLessons: EMPTY_SHARED_LESSONS_KEY
  }
}

export function resumedSharedLessonsState(
  resumed: boolean,
  kept: BotTurnSharedLessonsState | undefined,
  recordedKey: string | undefined,
  heldKey: string | undefined
): BotTurnSharedLessonsState {
  if (!resumed) {
    // Portable forks start with an empty handle chain but carry '?' when their source had lessons.
    return recordedKey === '?'
      ? { sharedLessons: null, launchedSharedLessons: null }
      : initialSharedLessonsState()
  }
  if (kept) {
    return {
      sharedLessons: kept.sharedLessons === '?' ? null : kept.sharedLessons,
      launchedSharedLessons: kept.launchedSharedLessons
    }
  }
  // '?' is persisted by unrunBotTurn, compaction, and forks when prior shared-lessons state is unknown.
  const sharedLessons =
    recordedKey === '?'
      ? null
      : recordedKey !== undefined
        ? recordedKey
        : heldKey && heldKey !== EMPTY_SHARED_LESSONS_KEY
          ? null
          : EMPTY_SHARED_LESSONS_KEY
  const launched = sharedLessons === EMPTY_SHARED_LESSONS_KEY ? EMPTY_SHARED_LESSONS_KEY : null
  return { sharedLessons, launchedSharedLessons: launched }
}

export function launchedSharedLessonsUpdate(
  entry: BotTurnSharedLessonsState,
  revision: string | null,
  delivered: boolean,
  failed: boolean
): BotTurnSharedLessonsState {
  if (failed) {
    return delivered && entry.sharedLessons !== EMPTY_SHARED_LESSONS_KEY
      ? { sharedLessons: null, launchedSharedLessons: null }
      : { sharedLessons: entry.sharedLessons, launchedSharedLessons: entry.launchedSharedLessons }
  }
  if (!delivered) {
    return {
      sharedLessons: entry.sharedLessons,
      launchedSharedLessons: entry.launchedSharedLessons
    }
  }
  const key = fingerprint(revision)
  if (revision === null && entry.sharedLessons !== EMPTY_SHARED_LESSONS_KEY) {
    return { sharedLessons: entry.sharedLessons, launchedSharedLessons: key }
  }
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
