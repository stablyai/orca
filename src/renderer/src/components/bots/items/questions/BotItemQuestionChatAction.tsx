import { ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { questionHomeOwned, questionOwnedElsewhere } from '../opening/bot-question-destination'
import type { Bot } from '#shared/bot-types'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { openBotChatTab } from '../../chats/bot-session-open'
import { cancelItemChatFollow } from '../opening/bot-item-beside-chat-open'
import { openBotQuestionInOwnerWindow } from '../opening/bot-question-cross-window'
import {
  beginBotItemQuestionOpen,
  isCurrentBotItemQuestionOpen
} from '../opening/bot-item-question-chat-target'

export function BotItemQuestionChatAction({
  bot,
  sessionId,
  itemUid,
  questionId,
  className
}: {
  bot: Bot
  sessionId: string
  itemUid: string
  questionId: string
  className: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const snapshot = useWindowOwnershipSnapshot()
  const visible = useAppStoreFields(
    ['unifiedTabsByWorktree', ...workspaceOwnerKeys],
    (state) =>
      !isBotGroupMemberSession(sessionId) &&
      (questionHomeOwned(state, workspaceId, bot.hostId, sessionId, snapshot) ||
        questionOwnedElsewhere(workspaceId, bot.hostId, sessionId, snapshot))
  )
  const owned = (): boolean =>
    !isBotGroupMemberSession(sessionId) &&
    questionHomeOwned(useAppStore.getState(), workspaceId, bot.hostId, sessionId)
  if (!visible) {
    return null
  }
  return (
    <button
      type="button"
      className={cn(
        'mt-2 flex max-w-full items-center gap-1.5 text-left text-xs text-muted-foreground',
        className
      )}
      onClick={() => {
        cancelItemChatFollow()
        if (!owned()) {
          if (
            questionOwnedElsewhere(workspaceId, bot.hostId, sessionId) &&
            openBotQuestionInOwnerWindow(bot, sessionId, { itemUid, questionId })
          ) {
            return
          }
          toast.info(t('sidebar.windowMarker.inAnotherWindow', 'In another window'))
          return
        }
        const requestId = beginBotItemQuestionOpen()
        void openBotChatTab(bot, sessionId, undefined, undefined, {
          requestId,
          itemUid,
          questionId
        }).catch(() => {
          if (isCurrentBotItemQuestionOpen(requestId) && owned()) {
            toast.info(t('nativeChat.linkedMessageMissing', "Couldn't find that message."))
          }
        })
      }}
    >
      <ExternalLink className="size-3 shrink-0" aria-hidden />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {t('bots.items.ask.showInChat', 'Show in chat')}
      </span>
    </button>
  )
}
