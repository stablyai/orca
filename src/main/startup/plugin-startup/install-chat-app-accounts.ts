import { isDeepStrictEqual } from 'node:util'
import { isBotHandoverSuppressed } from '../../bots/runs/bot-side-chat-handover'
import { botPluginAccounts } from '#shared/bot-types'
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
        await runtime.bots.update(botId, (bot) =>
          isDeepStrictEqual(botPluginAccounts(bot), accounts) ? null : { pluginAccounts: accounts }
        )
      },
      // Refused, not dropped: the chat app keeps a message that nobody confirmed.
      received: async () => {
        throw new Error('this Orca cannot answer in chat app plugins yet')
      },
      onStateChanged: () => runtime.notifyBotsChanged({ kinds: ['settings'] })
    }
  })
}
