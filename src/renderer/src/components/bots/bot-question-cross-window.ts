import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'
import type { BotOpenQuestion } from '#shared/window-ownership/bot-open-request'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  beginFreshBotItemQuestionOpen,
  isCurrentBotItemQuestionOpen
} from './items/bot-item-question-chat-target'
import { questionHomeOwned } from './items/bot-question-destination'

/** Sends a question's jump to the window drawing its chat. False when there is no route there. */
export function openBotQuestionInOwnerWindow(
  bot: Bot,
  sessionId: string,
  question: BotOpenQuestion
): boolean {
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  const requestId = beginFreshBotItemQuestionOpen()
  return routeBotOpen(bot, { kind: 'chat', sessionId, question }, (delivered) => {
    if (delivered || !isCurrentBotItemQuestionOpen(requestId)) {
      return
    }
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    // The other window may have closed and handed the chat back to this one.
    toast.info(
      questionHomeOwned(useAppStore.getState(), home, bot.hostId, sessionId)
        ? translate('nativeChat.linkedMessageMissing', "Couldn't find that message.")
        : translate('sidebar.windowMarker.inAnotherWindow', 'In another window')
    )
  })
}
