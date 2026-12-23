import { useEffect } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  useBotItemQuestionChatTarget,
  claimBotItemQuestion,
  consumeBotItemQuestion
} from '@/components/bots/items/bot-item-question-chat-target'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { botQuestionMessage } from './bot-question-message'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatNavigationRequest } from './use-native-chat-navigation-request'
import type { HistoryJumpResult, NativeChatHistoryJumpTarget } from './use-native-chat-history-jump'

export function botQuestionJumpStep(
  target: Extract<NativeChatHistoryJumpTarget, { kind: 'bot-question' }>,
  conversation: readonly NativeChatMessage[],
  slots: readonly NativeChatTranscriptSlot[],
  request: NativeChatNavigationRequest,
  holdHistory: () => void
): 'page' | 'stop' | 'landed' {
  if (useBotItemQuestionChatTarget.getState().target?.requestId !== target.requestId) {
    return 'stop'
  }
  const message = botQuestionMessage(conversation, target.itemUid, target.questionId)
  if (!message) {
    holdHistory()
    return 'page'
  }
  const slot = slots[nativeChatSlotIndexOf(slots, message.id)]
  if (
    slot?.kind !== 'message' ||
    !slot.drawsMessage ||
    !slot.needsYou?.some(
      (ask) => ask.uid === target.itemUid && ask.questionId === target.questionId
    )
  ) {
    return 'stop'
  }
  request.issue({
    kind: 'rail',
    messageId: message.id,
    requestId: request.nextRequestId(),
    fromLink: true,
    highlight: true,
    botQuestion: { itemUid: target.itemUid, questionId: target.questionId }
  })
  return 'landed'
}

export function useNativeChatBotQuestionJump({
  isVisible,
  ready,
  hostId,
  workspaceId,
  sessionId,
  startHistoryJump,
  beginNavigation,
  readerLeavesEnd,
  releaseHistory
}: {
  isVisible: boolean
  ready: boolean
  hostId?: ExecutionHostId
  workspaceId?: string
  sessionId: string | null
  startHistoryJump: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => void
  beginNavigation: () => void
  readerLeavesEnd: () => void
  releaseHistory: () => void
}): void {
  const target = useBotItemQuestionChatTarget((state) =>
    isVisible &&
    ready &&
    hostId !== undefined &&
    state.target?.hostId === hostId &&
    state.target.workspaceId === workspaceId &&
    state.target.sessionId === sessionId
      ? state.target
      : null
  )
  useEffect(() => {
    if (!target) {
      return
    }
    claimBotItemQuestion(target)
    beginNavigation()
    readerLeavesEnd()
    startHistoryJump(
      {
        kind: 'bot-question',
        itemUid: target.itemUid,
        questionId: target.questionId,
        requestId: target.requestId
      },
      (result) => {
        if (useBotItemQuestionChatTarget.getState().target !== target) {
          return
        }
        consumeBotItemQuestion(target)
        if (result === 'missing' || result === 'failed' || result === 'budget-exhausted') {
          releaseHistory()
          toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
        }
      }
    )
  }, [target, beginNavigation, readerLeavesEnd, startHistoryJump, releaseHistory])
}
