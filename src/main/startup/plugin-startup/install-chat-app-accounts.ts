import { movingAwayIn } from '../../bots/move/bot-move-intake'
import { isDeepStrictEqual } from 'node:util'
import { isBotHandoverSuppressed } from '../../bots/runs/bot-side-chat-handover'
import { botPluginAccounts } from '#shared/bot-types'
import { persistBotStore } from '../../bots/core/bot-controller-store'
import { runtimeConversationHost } from '../../external-conversations/external-conversation-runtime-host'
import { localReplyJournal } from '../../local-connectors/disconnect-replies'
import { runtimeBotOwnerNotice } from '../../bots/automations/bot-could-not-finish'
import { botOwnerNoticeText, type BotOwnerNoticeCode } from '../../bots/core/bot-owner-notice-copy'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { ChatAppOwnerNotice } from '../../plugins/chat-apps/chat-app-answer-rows'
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
      movingAway: movingAwayIn(store),
      seam: () => runtime.parts.bots.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      journal: async () => {
        await runtimeConversationHost(runtime).chat?.ensure()
        return localReplyJournal()
      },
      tellOwner: (notice) => tellOwner(runtime, store, notice),
      onStateChanged: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] })
    }
  })
}

const TITLES: Partial<Record<ChatAppOwnerNotice['code'], BotOwnerNoticeCode>> = {
  answerUnsure: 'answerMayMiss',
  chatClosed: 'chatStopped'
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
      title: botOwnerNoticeText(TITLES[code] ?? 'answerNotSent', { bot: bot.name, app: appName }),
      body: detail ? `${body} “${detail}”` : body,
      worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
      botId,
      ...(sessionId ? { paneKey: chatPaneKey(sessionId) } : {})
    })
  }
}
