import { isDeepStrictEqual } from 'node:util'
import { isBotHandoverSuppressed } from '../../bots/runs/bot-side-chat-handover'
import { botPluginAccounts } from '#shared/bot-types'
import { persistBotStore } from '../../bots/core/bot-controller-store'
import { runtimeConversationHost } from '../../external-conversations/external-conversation-runtime-host'
import { localReplyJournal } from '../../local-connectors/disconnect-replies'
import type { Store } from '../../persistence/loading-store/store'
import { installChatAppHost } from '../../plugins/chat-apps/chat-app-host-install'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

/** Desktop only: a server without a window has nobody to sign in. */
export function installChatAppAccounts(
  runtime: OrcaRuntimeService,
  store: Store,
  userDataPath: string
): void {
  runtime.parts.bots.chatAppHostLifecycle = installChatAppHost({
    userDataPath,
    deps: {
      botExists: (botId) => store.getBots().some((bot) => bot.id === botId),
      botBeingDeleted: isBotHandoverSuppressed,
      listAccounts: async (botId, accounts) => {
        try {
          await runtime.parts.bots.records.update(botId, (bot) =>
            isDeepStrictEqual(botPluginAccounts(bot), accounts)
              ? null
              : { pluginAccounts: accounts }
          )
        } catch (error) {
          // It waited for a deletion of the bot, so there is no list any more.
          if (store.getBots().some((bot) => bot.id === botId)) {
            throw error
          }
        }
        // On the disk before the login goes, which nobody could match with the list afterwards.
        await persistBotStore(store)
      },
      bot: (botId) => store.getBots().find((bot) => bot.id === botId),
      seam: () => runtime.parts.bots.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      journal: localReplyJournal,
      onStateChanged: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] })
    }
  })
}
