import { isDeepStrictEqual } from 'node:util'
import { isBotHandoverSuppressed } from '../../bots/runs/bot-side-chat-handover'
import { botPluginAccounts } from '#shared/bot-types'
import { persistBotStore } from '../../bots/core/bot-controller-store'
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
      // Refused, not dropped: the chat app keeps a message that nobody confirmed.
      received: async () => {
        throw new Error('this Orca cannot answer in chat app plugins yet')
      },
      onStateChanged: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] })
    }
  })
}
