// A new bot's first run in a chat: which rules its turn carries, from SOUL.md as the turn starts.
import { join } from 'node:path'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { BotHomeFilesystem } from './bot-home'
import { botFirstRunRules } from './bot-preamble'
import type { BotFirstRun } from './bot-turn-context-types'
import { botTurnFingerprint as fingerprint } from './bot-turn-memory-update'
import { writesHomeFile } from './bot-turn-source'

/** Null outside first run. `known`: SOUL.md as the turn already read it (null: missing or
 *  unreadable); read here when absent. */
export async function botTurnFirstRunRules(
  fs: Pick<BotHomeFilesystem, 'readText'> & Partial<Pick<BotHomeFilesystem, 'missing'>>,
  firstRun: BotFirstRun,
  sessionId: string,
  entry: { botId: string; folder: string; ownSoul: string | null },
  known?: string | null
): Promise<string | null> {
  if (!firstRun.active(entry.botId, sessionId)) {
    return null
  }
  const path = join(entry.folder, 'SOUL.md')
  const text = known === undefined ? await fs.readText(path) : known
  return botFirstRunRules({
    text,
    missing: text === null && (await fs.missing?.(path)) === true,
    botWrote: text !== null && entry.ownSoul === fingerprint(text)
  })
}

/** SOUL.md as a turn end read it, when that turn's own rows wrote it: the first-run rules keep
 *  letting the bot write its own file. */
export function botTurnOwnSoul(
  rows: readonly AgentJournalRenderItem[],
  soul: string | null
): { ownSoul?: string } {
  return rows.some(({ body }) => writesHomeFile(body, 'SOUL.md'))
    ? { ownSoul: fingerprint(soul) }
    : {}
}
