// What making a bot from a shared link or a built-in template uses of the runtime: its bots, the review
// the owner opened, and the normal automation create for each schedule, turned off.
import { botsRootFolder, localBotHomeFilesystem } from '../../../../../bots/workspaces/bot-home'
import type { BotShareCreateDeps } from '../../../../../bots/sharing/bot-share-create'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { discardInstalledBot } from '../roster/delete-cleanup'

export function botShareCreateDeps(
  runtime: OrcaRuntimeService,
  remoteOffer = false
): BotShareCreateDeps {
  return {
    bots: {
      create: (params, origin) => runtime.parts.bots.records.create(params, origin),
      setAvatarImage: (botId, bytes) => runtime.parts.bots.records.setAvatarImage(botId, bytes),
      discardUnfinished: (botId) => discardInstalledBot(runtime, botId)
    },
    filesystem: localBotHomeFilesystem,
    botsRoot: () => botsRootFolder(),
    reviewed: async (reviewId) => (await runtime.parts.bots.botShares()).reviewed(reviewId),
    createPausedSchedule: async (bot, schedule) => {
      await runtime.parts.commands.automations.create(
        {
          name: schedule.name,
          prompt: schedule.prompt,
          agentId: bot.agent,
          bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' },
          rrule: schedule.rrule,
          dtstart: Date.now(),
          ...(schedule.timezone ? { timezone: schedule.timezone, timezoneExplicit: true } : {}),
          enabled: false
        },
        undefined,
        undefined,
        remoteOffer ? bot.id : undefined
      )
    }
  }
}
