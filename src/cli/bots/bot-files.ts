import type { BotTempCleanupResult } from '#shared/bots/temp-files/bot-temp-files'
import { BotTempRetentionDaysSchema } from '#shared/bots/temp-files/bot-temp-files'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot-client'
import { readCallerBot } from './caller-bot'

function parseDaysFlag(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined
  }
  const num = Number(raw)
  const parsed = BotTempRetentionDaysSchema.safeParse(num)
  if (!parsed.success) {
    throw new RuntimeClientError('invalid_argument', 'Pass --days as a whole number from 1 to 365.')
  }
  return parsed.data
}

function formatBotCleanupText(result: BotTempCleanupResult): string {
  const lines: string[] = [
    result.dryRun
      ? `Dry run for bot ${result.botId} (no files changed):`
      : `Clean-up completed for bot ${result.botId}:`,
    `  Home folder: ${result.homeDir}`,
    `  Temp folder: ${result.tempDir}`,
    `  Temp retention: ${result.retentionDays === null ? 'off' : `${result.retentionDays} days`}`
  ]
  const moves = result.dryRun ? result.toMoveToTemp : result.movedToTemp
  const deletes = result.dryRun ? result.toDeleteFromTemp : result.deletedFromTemp
  lines.push(
    result.dryRun
      ? `  Would move to temp (${moves.length}): ${moves.length ? moves.map((item) => item.name).join(', ') : 'none'}`
      : `  Moved to temp (${moves.length}): ${moves.length ? moves.map((item) => item.name).join(', ') : 'none'}`
  )
  lines.push(
    result.dryRun
      ? `  Would delete from temp (${deletes.length}): ${deletes.length ? deletes.map((item) => item.name).join(', ') : 'none'}`
      : `  Deleted from temp (${deletes.length}): ${deletes.length ? deletes.map((item) => item.name).join(', ') : 'none'}`
  )
  const notableSkips = result.skipped.filter((item) => item.reason !== 'home_keep')
  if (notableSkips.length > 0) {
    lines.push(
      `  Skipped (${notableSkips.length}): ${notableSkips.map((item) => `${item.name} (${item.reason})`).join(', ')}`
    )
  }
  return lines.join('\n')
}

export const BOT_FILES_HANDLERS: Record<string, CommandHandler> = {
  'bot files cleanup': async ({ flags, client, json }) => {
    const selector = getPresentNonBlankStringFlag(flags, 'bot')
    const bot = selector ? await findBot(client, selector) : await readCallerBot(client)
    if (!bot) {
      throw new RuntimeClientError('invalid_argument', 'Pass --bot <name>.')
    }
    const retentionDays = parseDaysFlag(getPresentNonBlankStringFlag(flags, 'days'))
    const result = await callBots(client, 'bots.files.cleanup', {
      botId: bot.id,
      dryRun: flags.has('dry-run'),
      moveHomeClutter: flags.has('move-home'),
      cleanExpiredTemp: !flags.has('no-clean-temp'),
      ...(retentionDays !== undefined ? { retentionDays } : {})
    })
    printResult(result, json, formatBotCleanupText)
  }
}
