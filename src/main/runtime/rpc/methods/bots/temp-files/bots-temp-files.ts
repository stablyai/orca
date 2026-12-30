// RPC methods for per-bot temporary folder info, dry-run preview, and safe home/temp clean-up.
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import {
  BotTempFilesCleanupParams,
  BotTempFilesInfoParams
} from '#shared/rpc-contract/bots-temp-files-params'
import { runBotTempCleanup } from '../../../../../bots/temp-files/bot-temp-cleanup-service'
import { botTempFolderFor } from '../../../../../bots/temp-files/bot-temp-folder'
import { botHomeFolder } from '../../../../../bots/workspaces/bot-home'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { ownersRequestOnly } from '../access/owner-turn'

function requireBot(context: RpcContext, botId: string) {
  const bot = context.runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new InvalidArgumentError('bot_not_found')
  }
  return bot
}

export const BOT_TEMP_FILES_METHODS = [
  defineMethod({
    name: 'bots.files.tempInfo',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotTempFilesInfoParams,
    handler: (params, context): RpcResultByMethod['bots.files.tempInfo'] => {
      const bot = requireBot(context, params.botId)
      return {
        botId: bot.id,
        homeDir: botHomeFolder(bot),
        tempDir: botTempFolderFor(bot.id),
        retentionDays: bot.tempRetentionDays ?? null,
        pinnedHomeFiles: [...(bot.pinnedHomeFiles ?? [])]
      }
    }
  }),
  defineMethod({
    name: 'bots.files.cleanup',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotTempFilesCleanupParams,
    handler: async (params, context): Promise<RpcResultByMethod['bots.files.cleanup']> => {
      const dryRun = params.dryRun ?? true
      if (!dryRun) {
        await ownersRequestOnly(context, 'Only your owner runs temporary folder clean-up, in Orca.')
      }
      const bot = requireBot(context, params.botId)
      const retentionDays =
        params.retentionDays !== undefined ? params.retentionDays : (bot.tempRetentionDays ?? null)
      return runBotTempCleanup({
        botId: bot.id,
        homeDir: botHomeFolder(bot),
        tempDir: botTempFolderFor(bot.id),
        retentionDays,
        pinnedHomeFiles: bot.pinnedHomeFiles,
        dryRun,
        moveHomeClutter: params.moveHomeClutter ?? false,
        cleanExpiredTemp: params.cleanExpiredTemp ?? true
      })
    }
  })
]
