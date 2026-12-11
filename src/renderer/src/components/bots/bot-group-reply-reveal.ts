import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isBotProseBlock } from '../../../../shared/bot-quiet-result'
import {
  botGroupCompletedReply,
  botGroupTurnAnswerMessageId
} from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { openNativeChatSubagent } from '../native-chat/subagents/native-chat-open-subagent'
import type { BotGroupSession } from './BotGroupSessionReader'
import {
  botGroupReplyRoomKey,
  findBotGroupMailReply,
  finishBotGroupReplyReveal,
  isPendingBotGroupReplyReveal,
  type BotGroupReplyReveal
} from './bot-group-reply-reveal-store'
import {
  findRevealedGroupMailRow,
  findRevealedGroupTurnRow,
  flashRevealedRow
} from './bots-sidebar-reveal-dom'
import type { useBotGroupTranscript } from './use-bot-group-transcript'
import type { useBotTranscriptFollow } from './use-bot-transcript-follow'

export {
  revealBotGroupReply,
  useBotGroupReplyReveal,
  type BotGroupReplyReveal
} from './bot-group-reply-reveal-store'

/** Computes synthetic-reply provenance from projected prose and auto-expands a collapsed turn when
 *  its revealed reply row is hidden inside the fold. */
export function useBotGroupTurnReveal(input: {
  operationId: string
  reply: string | null | undefined
  answer: string | undefined
  revealReplyId: string | undefined
  subagentOpen: boolean
  expanded: boolean
  toggleExpanded: () => void
  projectedConversation: readonly NativeChatMessage[]
  messages: readonly NativeChatMessage[]
  slots: readonly { kind: string; message?: { id: string }; drawsMessage?: boolean }[]
}): { syntheticReplyId: string | undefined; answerRowId: string | undefined } {
  const {
    operationId,
    reply,
    answer,
    revealReplyId,
    subagentOpen,
    expanded,
    toggleExpanded,
    projectedConversation,
    messages,
    slots
  } = input
  const hasProjectedProse = useMemo(
    () =>
      projectedConversation.some(
        (message) => message.role === 'assistant' && message.blocks.some(isBotProseBlock)
      ),
    [projectedConversation]
  )
  const syntheticReplyId =
    Boolean(reply) && !hasProjectedProse ? `${operationId}:answer` : undefined
  const answerRowId = useMemo(
    () => botGroupTurnAnswerMessageId(messages, { operationId, answer }),
    [messages, operationId, answer]
  )
  useLayoutEffect(() => {
    if (!revealReplyId || subagentOpen || expanded) {
      return
    }
    const syntheticId = `${operationId}:answer`
    const canUseSynthetic = revealReplyId === syntheticId || syntheticReplyId === syntheticId
    const targetId = messages.some((message) => message.id === revealReplyId)
      ? revealReplyId
      : revealReplyId === syntheticId && answerRowId
        ? answerRowId
        : canUseSynthetic && messages.some((message) => message.id === syntheticId)
          ? syntheticId
          : undefined
    if (
      targetId &&
      !slots.some(
        (slot) => slot.kind === 'message' && slot.message?.id === targetId && slot.drawsMessage
      )
    ) {
      toggleExpanded()
    }
  }, [
    revealReplyId,
    subagentOpen,
    expanded,
    toggleExpanded,
    messages,
    slots,
    operationId,
    syntheticReplyId,
    answerRowId
  ])
  return { syntheticReplyId, answerRowId }
}

export function useBotGroupReplyJump(
  room: { hostId: ExecutionHostId | undefined; roomId: string; threadId: string | undefined },
  state: {
    replyReveal: BotGroupReplyReveal | null
    transcript: ReturnType<typeof useBotGroupTranscript>
    follow: ReturnType<typeof useBotTranscriptFollow>
    sessions: ReadonlyMap<string, BotGroupSession>
    error: string | null
    visible: boolean
  }
) {
  const { hostId, roomId, threadId } = room
  const { replyReveal, transcript, follow, sessions, error, visible } = state
  const t = useTranslate()
  const [missingReply, setMissingReply] = useState(false)
  const clearMissingReply = useCallback(() => setMissingReply(false), [])
  const pagingRef = useRef<{ reveal: BotGroupReplyReveal; inFlight: boolean } | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const key = hostId && !threadId ? botGroupReplyRoomKey(hostId, roomId) : null
  const selectedReply = replyReveal?.kind === 'reply' ? replyReveal.reply : null
  const post = selectedReply
    ? transcript.data?.messages.find((message) => message.id === selectedReply.messageId)
    : undefined
  const targetMail =
    selectedReply?.source === 'mail' ? findBotGroupMailReply(post, selectedReply) : undefined
  const targetTurn =
    selectedReply && selectedReply.source !== 'mail'
      ? post?.turns.find(
          (turn) =>
            turn.operationId === selectedReply.operationId && turn.botId === selectedReply.botId
        )
      : undefined
  const targetSession = targetTurn ? sessions.get(targetTurn.sessionId) : undefined
  const replyId = targetTurn
    ? (selectedReply?.replyMessageId ??
      botGroupCompletedReply(
        targetTurn.frozenItems ??
          targetSession?.groupTurnItems(targetTurn.operationId, targetTurn.workerDispatchIds) ??
          []
      )?.messageId ??
      (targetTurn.answer ? `${targetTurn.operationId}:answer` : undefined))
    : undefined

  useEffect(() => {
    if (!key || !replyReveal || !visible || !isPendingBotGroupReplyReveal(key, replyReveal)) {
      return
    }
    let cancelled = false
    const settle = (missing: boolean) => {
      if (mountedRef.current && isPendingBotGroupReplyReveal(key, replyReveal)) {
        setMissingReply(missing)
        finishBotGroupReplyReveal(key, replyReveal)
      }
    }
    const finish = (missing: boolean) => {
      if (!cancelled) {
        settle(missing)
      }
    }
    if (!selectedReply) {
      finish(true)
      return
    }
    if (transcript.readForReveal !== replyReveal) {
      return
    }
    if (error) {
      finish(true)
      return
    }
    if (!targetTurn && !targetMail) {
      if (
        transcript.earlierSequence !== undefined &&
        selectedReply.sequence < transcript.earlierSequence
      ) {
        void transcript.loadEarlierPage().catch(() => settle(true))
      } else {
        finish(true)
      }
      return
    }
    if (targetMail) {
      const frame = requestAnimationFrame(() => {
        const row = findRevealedGroupMailRow(
          follow.contentRef.current,
          selectedReply.messageId,
          targetMail.requestId
        )
        if (row) {
          follow.revealRow(row)
          flashRevealedRow(row)
        }
        finish(!row)
      })
      return () => {
        cancelled = true
        cancelAnimationFrame(frame)
      }
    }
    if (targetTurn) {
      openNativeChatSubagent(`bot-group-turn:${targetTurn.operationId}`, null)
      const frame = requestAnimationFrame(() => {
        const syntheticId = `${targetTurn.operationId}:answer`
        const terminal =
          Boolean(targetTurn.revoked || targetTurn.frozenItems) ||
          targetSession?.status === 'error' ||
          Boolean(targetSession?.readCurrent && !targetSession.hasOlder)
        const allowSynthetic = terminal && replyId !== syntheticId
        const row = findRevealedGroupTurnRow(
          follow.contentRef.current,
          targetTurn.operationId,
          replyId,
          allowSynthetic
        )
        if (row) {
          follow.revealRow(row)
          flashRevealedRow(row)
          finish(false)
          return
        }
        if (terminal) {
          finish(true)
          return
        }
        if (targetSession?.readCurrent && targetSession.hasOlder && !targetSession.loadingOlder) {
          if (pagingRef.current?.reveal === replyReveal && pagingRef.current.inFlight) {
            return
          }
          pagingRef.current = { reveal: replyReveal, inFlight: true }
          void targetSession.loadOlder().then(
            (result) => {
              if (pagingRef.current?.reveal === replyReveal) {
                pagingRef.current.inFlight = false
              }
              if (result === 'failed' || result === 'unchanged' || result === 'exhausted') {
                settle(true)
              }
            },
            () => {
              if (pagingRef.current?.reveal === replyReveal) {
                pagingRef.current.inFlight = false
              }
              settle(true)
            }
          )
        }
      })
      return () => {
        cancelled = true
        cancelAnimationFrame(frame)
      }
    }
    return undefined
  }, [
    key,
    replyReveal,
    visible,
    selectedReply,
    transcript,
    error,
    targetMail,
    targetTurn,
    targetSession,
    replyId,
    follow
  ])

  const notices = [
    ...(error ? [{ key: 'bot-group-error', kind: 'error' as const, text: error }] : []),
    ...(missingReply
      ? [
          {
            key: 'bot-group-reply-missing',
            kind: 'host' as const,
            tone: 'warning' as const,
            text: t('bots.groups.replyUnavailable', 'That reply could not be found.'),
            onDismiss: clearMissingReply
          }
        ]
      : [])
  ]

  return {
    notices,
    replyIdFor: (operationId: string) =>
      visible && transcript.readForReveal === replyReveal && operationId === targetTurn?.operationId
        ? replyId
        : undefined
  }
}
