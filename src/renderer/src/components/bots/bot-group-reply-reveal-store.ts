import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { BotGroupRoomUnavailableError, openBotGroupRoom } from '@/lib/bot-group-catalog'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import type {
  BotGroup,
  BotGroupMessage,
  BotGroupReplyPreview
} from '../../../../shared/bots/bot-group'
import type { BotGroupTranscript } from '../../../../shared/bots/bot-group-transcript'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

export type BotGroupReplyReveal =
  | { kind: 'reply'; reply: BotGroupReplyPreview }
  | { kind: 'missing' }

const pending = new Map<string, BotGroupReplyReveal>()
const listeners = new Set<() => void>()
let press = 0

export function botGroupReplyRoomKey(hostId: ExecutionHostId, roomId: string): string {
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

export function isPendingBotGroupReplyReveal(key: string, request: BotGroupReplyReveal): boolean {
  return pending.get(key) === request
}

export function useBotGroupReplyReveal(
  hostId: ExecutionHostId | undefined,
  roomId: string,
  threadId: string | undefined
): BotGroupReplyReveal | null {
  const key = hostId && !threadId ? botGroupReplyRoomKey(hostId, roomId) : null
  return useSyncExternalStore(
    subscribe,
    () => (key ? (pending.get(key) ?? null) : null),
    () => null
  )
}

export function finishBotGroupReplyReveal(key: string, request: BotGroupReplyReveal): void {
  if (pending.get(key) === request) {
    pending.delete(key)
    publish()
  }
}

export function findBotGroupMailReply(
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
        ? Boolean(findBotGroupMailReply(post, reply))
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
        botGroupReplyRoomKey(page.group.hostId, group.id),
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
