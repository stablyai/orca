import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { BotGroupRoomUnavailableError, openBotGroupRoom } from '@/lib/bot-group-catalog'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import {
  botGroupCompletedReply,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupReplyPreview
} from '../../../../shared/bots/bot-group'
import type { BotGroupTranscript } from '../../../../shared/bots/bot-group-transcript'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { openNativeChatSubagent } from '../native-chat/subagents/native-chat-open-subagent'
import type { BotGroupSession } from './BotGroupSessionReader'
import { escapeAttribute, flashRevealedRow } from './bots-sidebar-reveal-dom'
import type { useBotGroupTranscript } from './use-bot-group-transcript'
import type { useBotTranscriptFollow } from './use-bot-transcript-follow'

export type BotGroupReplyReveal =
  | { kind: 'reply'; reply: BotGroupReplyPreview }
  | { kind: 'missing' }

const pending = new Map<string, BotGroupReplyReveal>()
const listeners = new Set<() => void>()
let press = 0

function roomKey(hostId: ExecutionHostId, roomId: string): string {
  return `${hostId}\0${roomId}`
}

function publish(): void {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useBotGroupReplyReveal(
  hostId: ExecutionHostId | undefined,
  roomId: string,
  threadId: string | undefined
): BotGroupReplyReveal | null {
  const key = hostId && !threadId ? roomKey(hostId, roomId) : null
  return useSyncExternalStore(
    subscribe,
    () => (key ? (pending.get(key) ?? null) : null),
    () => null
  )
}

function finishBotGroupReplyReveal(key: string, request: BotGroupReplyReveal): void {
  if (pending.get(key) === request) {
    pending.delete(key)
    publish()
  }
}

function findMailReply(
  post: BotGroupMessage | undefined,
  reply: Extract<BotGroupReplyPreview, { source: 'mail' }>
) {
  return post?.remoteAsks?.find(
    (ask) =>
      ask.requestId === reply.requestId &&
      ask.environmentId === reply.environmentId &&
      ask.botId === reply.botId &&
      ask.reply?.kind === 'answer' &&
      (!reply.replyMessageId ||
        !ask.reply.messageId ||
        ask.reply.messageId === reply.replyMessageId)
  )
}

/** Opens the group's main room and queues a reveal for the exact reply shown in the sidebar row. */
export async function revealBotGroupReply(
  group: BotGroup,
  reply: BotGroupReplyPreview,
  onOpen: () => void
): Promise<void> {
  const selected = ++press
  pending.clear()
  publish()
  try {
    const page = await callBotGroupRpc<BotGroupTranscript>(group, 'bots.groups.read', {
      groupId: group.id,
      beforeSequence: reply.sequence + 1
    })
    if (selected !== press) {
      return
    }
    const post = page.messages.find((message) => message.id === reply.messageId)
    const found =
      reply.source === 'mail'
        ? Boolean(findMailReply(post, reply))
        : Boolean(
            post?.turns.some(
              (turn) => turn.operationId === reply.operationId && turn.botId === reply.botId
            )
          )
    const opened = await openBotGroupRoom(
      page.group,
      group.id,
      page.group.name,
      () => selected === press
    )
    if (opened && selected === press) {
      pending.set(
        roomKey(page.group.hostId, group.id),
        found ? { kind: 'reply', reply } : { kind: 'missing' }
      )
      publish()
      onOpen()
    }
  } catch (error) {
    if (
      selected === press &&
      !(error instanceof BotGroupRoomUnavailableError && error.userNotified)
    ) {
      toast.error(
        translate('bots.groups.openUnavailable', 'Could not open “{{name}}”.', {
          name: group.name
        })
      )
    }
  }
}

export function useBotGroupReplyJump(
  room: { hostId: ExecutionHostId | undefined; roomId: string; threadId: string | undefined },
  replyReveal: BotGroupReplyReveal | null,
  transcript: ReturnType<typeof useBotGroupTranscript>,
  follow: ReturnType<typeof useBotTranscriptFollow>,
  sessions: ReadonlyMap<string, BotGroupSession>,
  error: string | null,
  visible: boolean
) {
  const { hostId, roomId, threadId } = room
  const t = useTranslate()
  const [missingReply, setMissingReply] = useState(false)
  const clearMissingReply = useCallback(() => setMissingReply(false), [])
  const pagingRef = useRef<{ reveal: BotGroupReplyReveal; inFlight: boolean } | null>(null)
  const key = hostId && !threadId ? roomKey(hostId, roomId) : null
  const selectedReply = replyReveal?.kind === 'reply' ? replyReveal.reply : null
  const post = selectedReply
    ? transcript.data?.messages.find((message) => message.id === selectedReply.messageId)
    : undefined
  const targetMail =
    selectedReply?.source === 'mail' ? findMailReply(post, selectedReply) : undefined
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
    if (!key || !replyReveal || !visible || pending.get(key) !== replyReveal) {
      return
    }
    let cancelled = false
    const finish = (missing: boolean) => {
      if (!cancelled && pending.get(key) === replyReveal) {
        setMissingReply(missing)
        finishBotGroupReplyReveal(key, replyReveal)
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
        void transcript.loadEarlierPage().catch(() => finish(true))
      } else {
        finish(true)
      }
      return
    }
    if (targetMail) {
      const frame = requestAnimationFrame(() => {
        const row = follow.contentRef.current?.querySelector<HTMLElement>(
          `[data-group-post="${escapeAttribute(selectedReply.messageId)}"] [data-group-remote-ask="${escapeAttribute(targetMail.requestId)}"]`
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
        const turnSelector = `[data-group-turn="${escapeAttribute(targetTurn.operationId)}"]`
        const syntheticReplyId = `${targetTurn.operationId}:answer`
        const row =
          (replyId
            ? follow.contentRef.current?.querySelector<HTMLElement>(
                `${turnSelector} [data-native-chat-assistant-message-id="${escapeAttribute(replyId)}"]`
              )
            : null) ??
          (targetTurn.answer || targetTurn.reply
            ? follow.contentRef.current?.querySelector<HTMLElement>(
                `${turnSelector} [data-native-chat-assistant-message-id="${escapeAttribute(syntheticReplyId)}"]`
              )
            : null)
        if (row) {
          follow.revealRow(row)
          flashRevealedRow(row)
          finish(false)
          return
        }
        if (
          targetTurn.revoked ||
          targetTurn.frozenItems ||
          targetSession?.status === 'error' ||
          (targetSession?.readCurrent && !targetSession.hasOlder)
        ) {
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
                finish(true)
              }
            },
            () => finish(true)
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
