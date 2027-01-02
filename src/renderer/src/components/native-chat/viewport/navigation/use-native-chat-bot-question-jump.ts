import { useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  useBotItemQuestionChatTarget,
  completeBotItemQuestionFailure,
  beginQuestionHistory,
  finishQuestionHistory,
  isCurrentBotItemQuestionOpen,
  onQuestionOwnershipLoss,
  isQuestionReplacementPending,
  claimBotItemQuestion,
  consumeBotItemQuestion
} from '@/components/bots/items/opening/bot-item-question-chat-target'
import type { BotItemQuestionChatTarget } from '@/components/bots/items/opening/bot-item-question-chat-target'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { botQuestionMessage } from './bot-question-message'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatNavigationRequest } from './use-native-chat-navigation-request'
import type { HistoryJumpResult, NativeChatHistoryJumpTarget } from './use-native-chat-history-jump'
import { NativeChatViewTabContext } from '../../pane/ownership/native-chat-view-memory'

/** How long a shown chat may stay behind its host before the search gives up. */
const QUESTION_CATCH_UP_TIMEOUT_MS = 30_000

export function botQuestionJumpStep(
  target: Extract<NativeChatHistoryJumpTarget, { kind: 'bot-question' }>,
  conversation: readonly NativeChatMessage[],
  slots: readonly NativeChatTranscriptSlot[],
  request: NativeChatNavigationRequest,
  finishCheckpoint: QuestionCheckpointFinish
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
      finishCheckpoint(active, false)
      finishQuestionHistory(active, true)
      consumeBotItemQuestion(active)
    },
    onFailed: () => failQuestion(active, finishCheckpoint)
  })
  return 'landed'
}

type QuestionCheckpointFinish = (
  target: BotItemQuestionChatTarget,
  restore: boolean
) => ((completionToken: number | null) => void) | undefined

function failQuestion(
  target: BotItemQuestionChatTarget,
  finishCheckpoint: QuestionCheckpointFinish,
  restore = true
): void {
  if (useBotItemQuestionChatTarget.getState().target !== target) {
    return
  }
  const restoreCheckpoint = finishCheckpoint(target, restore)
  finishQuestionHistory(target, false)
  const completionToken = completeBotItemQuestionFailure(target)
  restoreCheckpoint?.(completionToken)
  if (completionToken !== null && isCurrentBotItemQuestionOpen(completionToken)) {
    toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
  }
}

export function useNativeChatBotQuestionJump({
  isVisible,
  ready,
  readCurrent,
  hostId,
  workspaceId,
  sessionId,
  startHistoryJump,
  beginNavigation,
  readerLeavesEnd,
  beginQuestionRetention,
  beginCheckpoint,
  attachCheckpoint,
  finishCheckpoint,
  ownerKey,
  returnToLive,
  conversation
}: {
  isVisible: boolean
  ready: boolean
  readCurrent?: boolean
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
  beginCheckpoint: (target: BotItemQuestionChatTarget) => boolean
  attachCheckpoint: (target: BotItemQuestionChatTarget) => void
  finishCheckpoint: QuestionCheckpointFinish
  ownerKey: string
  returnToLive?: () => void
  conversation: readonly NativeChatMessage[]
}): void {
  const { tabId } = useContext(NativeChatViewTabContext) ?? {}
  const shownTarget = useBotItemQuestionChatTarget((state) =>
    isVisible &&
    hostId !== undefined &&
    state.target?.hostId === hostId &&
    state.target.workspaceId === workspaceId &&
    state.target.sessionId === sessionId &&
    (!state.target.tabId || state.target.tabId === tabId)
      ? state.target
      : null
  )
  const target = ready ? shownTarget : null
  const behind = !ready || readCurrent === false
  const started = useRef<typeof target>(null)
  const switching = useRef<typeof target>(null)
  const attempt = useRef<{ target: BotItemQuestionChatTarget; ownerKey: string } | null>(null)
  useLayoutEffect(() => {
    const previous = attempt.current
    if (previous && previous.ownerKey !== ownerKey) {
      attempt.current = null
      started.current = null
      switching.current = null
      failQuestion(previous.target, finishCheckpoint, false)
    }
  }, [finishCheckpoint, ownerKey])
  useEffect(
    () => () => {
      started.current = null
      switching.current = null
    },
    [isVisible, sessionId]
  )
  useEffect(() => {
    if (!target || useBotItemQuestionChatTarget.getState().target !== target) {
      return
    }
    const stopOwnership = onQuestionOwnershipLoss(target, () => {
      finishCheckpoint(target, false)
      finishQuestionHistory(target, false)
    })
    const unsubscribe = useBotItemQuestionChatTarget.subscribe((state, previous) => {
      if (previous.target === target && state.target !== target) {
        if (!isQuestionReplacementPending(target)) {
          finishCheckpoint(target, false)
        }
        finishQuestionHistory(target, false)
        beginNavigation()
      }
    })
    return () => {
      stopOwnership()
      unsubscribe()
    }
  }, [beginNavigation, finishCheckpoint, target])
  // Not on a failed read: the search goes on, and its pages would count as the reader's own browsing.
  useEffect(
    () => () => {
      if (shownTarget) {
        finishQuestionHistory(shownTarget, false)
      }
    },
    [shownTarget]
  )
  // Claiming a question ends the store's own expiry, so a chat that never catches up ends it here.
  useEffect(() => {
    if (!shownTarget || !behind) {
      return
    }
    const timer = setTimeout(() => {
      // A remounted view that never became ready has not taken the saved history over yet.
      attachCheckpoint(shownTarget)
      failQuestion(shownTarget, finishCheckpoint)
    }, QUESTION_CATCH_UP_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [attachCheckpoint, behind, finishCheckpoint, shownTarget])
  useEffect(() => {
    if (
      !target ||
      useBotItemQuestionChatTarget.getState().target !== target ||
      started.current === target
    ) {
      return
    }
    claimBotItemQuestion(target)
    attachCheckpoint(target)
    attempt.current = { target, ownerKey }
    beginNavigation()
    if (beginQuestionRetention) {
      beginQuestionHistory(target, beginQuestionRetention)
    }
    readerLeavesEnd()
    if (returnToLive && !botQuestionMessage(conversation, target.itemUid, target.questionId)) {
      if (switching.current === target) {
        return
      }
      switching.current = target
      if (!beginCheckpoint(target)) {
        switching.current = null
        failQuestion(target, finishCheckpoint, false)
      }
      return
    }
    switching.current = null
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
          failQuestion(target, finishCheckpoint)
        }
      }
    )
  }, [
    target,
    beginNavigation,
    readerLeavesEnd,
    startHistoryJump,
    beginQuestionRetention,
    beginCheckpoint,
    attachCheckpoint,
    finishCheckpoint,
    ownerKey,
    returnToLive,
    conversation
  ])
}
