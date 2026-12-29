import type { Bot } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { removeBotShare } from './bot-share-access'

/** Takes one person off a bot: their share, devices and open workspace go, their automations pause. */
export async function endBotShare(
  runtime: OrcaRuntimeService,
  botId: string,
  shareId: string
): Promise<Bot> {
  const bot = await removeBotShare(
    {
      update: (id, edit) => runtime.parts.bots.records.update(id, edit),
      devices: runtime.parts.host.botShareDevices,
      automations: {
        list: () => runtime.parts.commands.automations.listForScope().automations,
        pause: async (ids) => {
          const results = await runtime.parts.commands.automations.updateMany(
            ids.map((id) => ({ id, updates: { enabled: false } }))
          )
          for (const result of results) {
            if ('error' in result) {
              console.warn('[bots] could not pause a removed teammate’s automation', {
                botId,
                automationId: result.id
              })
            }
          }
        }
      }
    },
    botId,
    shareId
  )
  await runtime.parts.workspaceRemoval.teammateWorkspaceEnding.endUnshared()
  return bot
}
