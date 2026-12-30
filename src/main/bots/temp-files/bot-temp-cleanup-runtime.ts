// The runtime's one bot temp clean-up scheduler, ticked alongside Look around and Tidy-up.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botHomeFolder } from '../workspaces/bot-home'
import { botTempFolderFor } from './bot-temp-folder'
import { BotTempCleanupScheduler } from './bot-temp-cleanup-scheduler'

const schedulers = new WeakMap<object, BotTempCleanupScheduler>()

export function runtimeBotTempCleanupScheduler(
  runtime: OrcaRuntimeService
): BotTempCleanupScheduler {
  const existing = schedulers.get(runtime)
  if (existing) {
    return existing
  }
  const scheduler = new BotTempCleanupScheduler({
    listBots: () => runtime.parts.bots.records.list(),
    botsEnabled: () => runtime.parts.bots.records.enabled(),
    homeDirOf: (bot) => botHomeFolder(bot),
    tempDirOf: (botId) => botTempFolderFor(botId),
    onBotError: (botId, error) =>
      console.warn('[bots] temp clean-up sweep failed for bot', botId, error)
  })
  schedulers.set(runtime, scheduler)
  return scheduler
}
