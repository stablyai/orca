import { readHostBots } from '@/lib/bot-catalog-snapshot'
import type { BotOnHost } from '@/lib/bot-hosts'
import { isBotHomeTabOwnedLocally } from '@/lib/workspace/ownership/route-bot-open'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../shared/bot-types'
import {
  isCurrentBotItemQuestionOpen,
  questionOwnershipUnavailable,
  targetBotItemQuestion
} from './items/bot-item-question-chat-target'

export type BotQuestionOpen = { itemUid: string; questionId: string; requestId: number }

type BotHome = Pick<Bot, 'folderWorkspaceId'> & BotOnHost

export function botQuestionOpen(bot: BotHome, sessionId: string, question?: BotQuestionOpen) {
  const current = (): boolean => !question || isCurrentBotItemQuestionOpen(question.requestId)
  const owned = (): boolean => {
    const id =
      'id' in bot && typeof bot.id === 'string'
        ? bot.id
        : readHostBots(bot.hostId).find(
            (entry) => entry.folderWorkspaceId === bot.folderWorkspaceId
          )?.id
    return (
      !!id &&
      isBotHomeTabOwnedLocally({
        id,
        hostId: bot.hostId,
        folderWorkspaceId: bot.folderWorkspaceId,
        chatSessionId: sessionId
      })
    )
  }
  const finish = (
    opened: boolean,
    destination?: { workspaceId: string; hostId: BotHome['hostId']; tabId: string }
  ): boolean => {
    if (opened && question && current()) {
      if (!owned()) {
        questionOwnershipUnavailable(question.requestId)
        return false
      }
      targetBotItemQuestion({
        ...question,
        hostId: destination?.hostId ?? bot.hostId,
        ...(destination ? { tabId: destination.tabId } : {}),
        sessionId,
        workspaceId: destination?.workspaceId ?? folderWorkspaceKey(bot.folderWorkspaceId)
      })
    }
    return opened
  }
  return { current, owned, finish }
}
