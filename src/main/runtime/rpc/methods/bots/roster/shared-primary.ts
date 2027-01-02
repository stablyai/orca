import type { BotRpcResults } from '#shared/rpc-contract/bots-rpc-results'
import { BotSharedPrimary, primaryChanges } from '#shared/bots/settings/bot-shared-primary'
import { sameBotAgentSetup } from '#shared/bots/settings/bot-agent-setup'
import { validateSharedPrimary } from '../../../../../bots/settings/bot-agent-setup-validation'
import { syncBotLaunchOptions } from '../../../../../bots/chats/bot-launch-sync'
import { linkBotOwnSkills } from '../../../../../bots/skills/bot-own-skills'
import { botHomeFolder } from '../../../../../bots/workspaces/bot-home'
import { botUpdateChangeOriginOf } from '../../../callers/rpc-change-origin'
import { defineMethod, InvalidArgumentError, notShared } from '../../../core'
import { ownersRequestOnly } from '../access/owner-turn'

export const BOT_SHARED_PRIMARY_METHOD = defineMethod({
  name: 'bots.setSharedPrimary',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotSharedPrimary,
  handler: async (edit, context) => {
    await ownersRequestOnly(context, 'Only the owner can change the shared bot model.')
    const { runtime } = context
    const records = runtime.parts.bots.records
    records.assertEnabled()
    if (
      edit.setup
        ? !edit.setup.launch?.model ||
          Object.keys(edit.setup.launch.options ?? {}).some((key) => key !== 'effort') ||
          !edit.bots.some((b) => b.follow)
        : edit.bots.some((b) => b.follow)
    ) {
      throw new InvalidArgumentError(
        'Select a model and at least one bot, or clear the shared model.'
      )
    }
    const changes = primaryChanges(records.restingHere(), edit)
    if (!changes) {
      throw new InvalidArgumentError('Bot settings changed. Review the list again.')
    }
    await validateSharedPrimary(runtime, changes)
    const unsynced: BotRpcResults['bots.setSharedPrimary']['unsynced'] = []
    if (!edit.preview && changes.length) {
      const saved = await records.saveSharedPrimary(edit)
      const origin = botUpdateChangeOriginOf(context, {})
      for (const { bot, next } of saved) {
        if (bot.agent !== next.agent) {
          void linkBotOwnSkills(botHomeFolder(next), { agent: next.agent }).catch(() => {})
        }
        if (!sameBotAgentSetup(bot, next)) {
          const reason = await syncBotLaunchOptions(runtime, next.id, next, bot, origin)
          if (reason !== 'synced') {
            unsynced.push({ name: next.name, reason })
          }
        }
      }
    }
    return { changed: changes.map(({ bot }) => bot.name), unsynced }
  }
})
