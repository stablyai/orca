import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  useBotItemQuestionChatTarget,
  cancelBotItemQuestionOpen,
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
  const active = useBotItemQuestionChatTarget.getState().target
  if (active?.requestId !== target.requestId) {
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
    botQuestion: { itemUid: target.itemUid, questionId: target.questionId },
    onLanded: () => consumeBotItemQuestion(active)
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
  releaseHistory,
  returnToLive,
  conversation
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
  returnToLive?: () => void
  conversation: readonly NativeChatMessage[]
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
  const started = useRef<typeof target>(null)
  useEffect(
    () => () => {
      started.current = null
    },
    [isVisible, sessionId]
  )
  useEffect(() => {
    if (!target) {
      return
    }
    return useBotItemQuestionChatTarget.subscribe((state, previous) => {
      if (previous.target === target && state.target !== target) {
        beginNavigation()
      }
    })
  }, [beginNavigation, target])
  useEffect(() => {
    if (!target || started.current === target) {
      return
    }
    claimBotItemQuestion(target)
    beginNavigation()
    readerLeavesEnd()
    if (returnToLive && !botQuestionMessage(conversation, target.itemUid, target.questionId)) {
      returnToLive()
      return
    }
    started.current = target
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
        if (result === 'superseded') {
          cancelBotItemQuestionOpen()
        } else if (result === 'missing' || result === 'failed' || result === 'budget-exhausted') {
          consumeBotItemQuestion(target)
          releaseHistory()
          toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
        }
      }
    )
  }, [
    target,
    beginNavigation,
    readerLeavesEnd,
    startHistoryJump,
    releaseHistory,
    returnToLive,
    conversation
  ])
}
