// This host's bots as `orca bot list` names them: what each is for, and who it reports to.
import { join } from 'node:path'
import {
  type BotRosterEntry,
  botRosterFields,
  botRosterReportingLines,
  soulSpecialty
} from '../../shared/bot-roster'
import type { Bot } from '../../shared/bot-types'
import { type BotHomeFilesystem, botHomeFolder } from './bot-home'

/** What each bot is for is read from its SOUL.md now, so an edit shows at once. */
export function readHostBotRoster(
  bots: readonly Bot[],
  botsRoot: string,
  filesystem: Pick<BotHomeFilesystem, 'readText'>
): Promise<BotRosterEntry[]> {
  const reporting = botRosterReportingLines(bots)
  return Promise.all(
    bots.map(async (bot) => ({
      ...botRosterFields(bot),
      specialty: soulSpecialty(
        await filesystem.readText(join(botHomeFolder(bot, botsRoot), 'SOUL.md'))
      ),
      ...reporting.get(bot.id)
    }))
  )
}
