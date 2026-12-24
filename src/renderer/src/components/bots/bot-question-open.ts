import { readHostBots } from '@/lib/bot-catalog-snapshot'
import type { BotOnHost } from '@/lib/bot-hosts'
import { questionHomeOwned, questionOpenedDestination } from './items/bot-question-destination'
import type { StructuredSessionOpenResult } from '../../../../shared/agent-session/view/open-structured-agent-session'
import { useAppStore } from '@/store'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { questionSessionOpenDeps } from './items/bot-question-session-deps'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../shared/bot-types'
import {
  isCurrentBotItemQuestionOpen,
  cancelBotItemQuestionOpen,
  questionOwnershipUnavailable,
  targetBotItemQuestion
} from './items/bot-item-question-chat-target'

export type BotQuestionOpen = { itemUid: string; questionId: string; requestId: number }

type BotHome = Pick<Bot, 'folderWorkspaceId'> & BotOnHost

export function botQuestionOpen(bot: BotHome, sessionId: string, question?: BotQuestionOpen) {
  const current = (): boolean => !question || isCurrentBotItemQuestionOpen(question.requestId)
  let openedDestination: ReturnType<typeof questionOpenedDestination> = null
  const twinOptions = question
    ? {
        hostId: bot.hostId,
        onFocused: (workspaceId: string, hostId: BotHome['hostId'], tabId: string) => {
          openedDestination = { workspaceId, hostId, tabId }
        }
      }
    : undefined
  const options = question
    ? {
        current,
        onOpened: (result: Extract<StructuredSessionOpenResult, { kind: 'opened' }>) => {
          openedDestination = questionOpenedDestination(result, bot.hostId, sessionId)
        }
      }
    : {}
  const owned = (): boolean => {
    const id =
      'id' in bot && typeof bot.id === 'string'
        ? bot.id
        : readHostBots(bot.hostId).find(
            (entry) => entry.folderWorkspaceId === bot.folderWorkspaceId
          )?.id
    return (
      !!id &&
      questionHomeOwned(
        useAppStore.getState(),
        folderWorkspaceKey(bot.folderWorkspaceId),
        bot.hostId,
        sessionId
      )
    )
  }
  const finish = (
    opened: boolean,
    destination:
      | { workspaceId: string; hostId: BotHome['hostId']; tabId: string }
      | undefined = openedDestination ?? undefined
  ): boolean => {
    if (opened && question && current()) {
      if (!owned()) {
        questionOwnershipUnavailable(question.requestId)
        return false
      }
      if (!destination) {
        cancelBotItemQuestionOpen()
        toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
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
  const deps = (signal?: AbortSignal) =>
    question ? questionSessionOpenDeps(bot.hostId, signal) : undefined
  return { current, owned, finish, options, twinOptions, deps }
}
