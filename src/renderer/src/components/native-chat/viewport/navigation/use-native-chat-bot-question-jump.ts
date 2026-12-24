import { useContext, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  useBotItemQuestionChatTarget,
  cancelBotItemQuestionOpen,
  beginQuestionHistory,
  finishQuestionHistory,
  onQuestionOwnershipLoss,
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
import { NativeChatViewTabContext } from '../../pane/ownership/native-chat-view-memory'

export function botQuestionJumpStep(
  target: Extract<NativeChatHistoryJumpTarget, { kind: 'bot-question' }>,
  conversation: readonly NativeChatMessage[],
  slots: readonly NativeChatTranscriptSlot[],
  request: NativeChatNavigationRequest
): 'page' | 'stop' | 'landed' {
  const active = useBotItemQuestionChatTarget.getState().target
  if (active?.requestId !== target.requestId) {
    return 'stop'
  }
  const message = botQuestionMessage(conversation, target.itemUid, target.questionId)
  if (!message) {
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
    onLanded: () => {
      finishQuestionHistory(active, true)
      consumeBotItemQuestion(active)
    },
    onFailed: () => failQuestion(active)
  })
  return 'landed'
}

function failQuestion(
  target: NonNullable<ReturnType<typeof useBotItemQuestionChatTarget.getState>['target']>
): void {
  if (useBotItemQuestionChatTarget.getState().target !== target) {
    return
  }
  finishQuestionHistory(target, false)
  cancelBotItemQuestionOpen()
  toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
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
  beginQuestionRetention,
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
  beginQuestionRetention?: () => (landed: boolean) => void
  returnToLive?: () => void
  conversation: readonly NativeChatMessage[]
}): void {
  const { tabId } = useContext(NativeChatViewTabContext) ?? {}
  const target = useBotItemQuestionChatTarget((state) =>
    isVisible &&
    ready &&
    hostId !== undefined &&
    state.target?.hostId === hostId &&
    state.target.workspaceId === workspaceId &&
    state.target.sessionId === sessionId &&
    (!state.target.tabId || state.target.tabId === tabId)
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
    const stopOwnership = onQuestionOwnershipLoss(target, () =>
      finishQuestionHistory(target, false)
    )
    const unsubscribe = useBotItemQuestionChatTarget.subscribe((state, previous) => {
      if (previous.target === target && state.target !== target) {
        finishQuestionHistory(target, false)
        beginNavigation()
      }
    })
    return () => {
      stopOwnership()
      unsubscribe()
      finishQuestionHistory(target, false)
    }
  }, [beginNavigation, target])
  useEffect(() => {
    if (!target || started.current === target) {
      return
    }
    claimBotItemQuestion(target)
    beginNavigation()
    if (beginQuestionRetention) {
      beginQuestionHistory(target, beginQuestionRetention)
    }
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
        if (
          result === 'superseded' ||
          result === 'missing' ||
          result === 'failed' ||
          result === 'budget-exhausted'
        ) {
          failQuestion(target)
        }
      }
    )
  }, [
    target,
    beginNavigation,
    readerLeavesEnd,
    startHistoryJump,
    beginQuestionRetention,
    returnToLive,
    conversation
  ])
}
