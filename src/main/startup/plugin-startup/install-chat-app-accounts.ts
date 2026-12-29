import { isDeepStrictEqual } from 'node:util'
import { isBotHandoverSuppressed } from '../../bots/runs/bot-side-chat-handover'
import { botPluginAccounts } from '#shared/bot-types'
import { persistBotStore } from '../../bots/core/bot-controller-store'
import { runtimeConversationHost } from '../../external-conversations/external-conversation-runtime-host'
import { localReplyJournal } from '../../local-connectors/disconnect-replies'
import { runtimeBotOwnerNotice } from '../../bots/automations/bot-could-not-finish'
import { botOwnerNoticeText } from '../../bots/core/bot-owner-notice-copy'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { ChatAppOwnerNotice } from '../../plugins/chat-apps/chat-app-answer-rows'
import type { Store } from '../../persistence/loading-store/store'
import { membersOfMovedGroup } from '../../plugins/chat-apps/chat-app-moved-group'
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
          await runtime.bots.update(botId, (bot) =>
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
      groupMoved: async (botId, account, from, to) => {
        await runtime.bots.update(botId, (bot) => {
          const members = membersOfMovedGroup(bot.members, account, from, to)
          return members && { members }
        })
      },
      bot: (botId) => store.getBots().find((bot) => bot.id === botId),
      seam: () => runtime.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      journal: async () => {
        await runtimeConversationHost(runtime).chat?.ensure()
        return localReplyJournal()
      },
      tellOwner: (notice) => tellOwner(runtime, store, notice),
      onStateChanged: () => runtime.notifyBotsChanged({ kinds: ['settings'] })
    }
  })
}

function tellOwner(
  runtime: OrcaRuntimeService,
  store: Store,
  { botId, about, code, appName, detail, sessionId }: ChatAppOwnerNotice
): void {
  const bot = store.getBots().find(({ id }) => id === botId)
  if (bot?.notifications.couldNotFinish) {
    const body = botOwnerNoticeText(code, { app: appName })
    runtimeBotOwnerNotice(runtime).notify({
      id: `chat-app-answer:${about}`,
      title: botOwnerNoticeText(code === 'answerUnsure' ? 'answerMayMiss' : 'answerNotSent', {
        bot: bot.name,
        app: appName
      }),
      body: detail ? `${body} “${detail}”` : body,
      worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
      botId,
      paneKey: chatPaneKey(sessionId)
    })
  }
}
