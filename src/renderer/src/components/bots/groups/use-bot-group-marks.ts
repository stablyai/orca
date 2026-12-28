import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { startBotGroupThread } from '@/lib/bot-group-catalog'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { botTarget, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { BOTS_GROUP_ROOM_MARKS_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { botGroupRoomConcerned } from '#shared/bots/core/bot-change-scope'
import {
  withBotGroupTurnAnswer,
  withBotGroupTurnEdit,
  type BotGroup,
  type BotGroupTurn
} from '#shared/bots/groups/bot-group'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  readBotGroupMarks,
  type BotGroupMarksPage,
  type BotGroupPostMark
} from '#shared/bots/groups/bot-group-room-marks'
import { botErrorText } from '../core/bot-presentation'

export type BotGroupMarks = {
  groupId: string
  threadId: string | undefined
  byPost: ReadonlyMap<string, BotGroupPostMark>
  react: (postId: string, emoji: string) => void
  edit: (postId: string, text: string) => Promise<void>
  /** Opens the thread of a post, starting it if it has none; null inside a thread. */
  openThread: ((postId: string) => void) | null
}

/** Null where the room's host has no reactions or edits, which hides their controls. */
export const BotGroupMarksContext = createContext<BotGroupMarks | null>(null)

const NONE: ReadonlyMap<string, BotGroupPostMark> = new Map()

/** Whether the group's host has post marks, search, scheduled posts and canvases. */
export function useBotGroupRoomTools(group: BotRef | undefined): boolean {
  const target = group ? botTarget(group) : null
  const remote = target !== null && runtimeTargetEnvironmentId(target) !== null
  const capability = useStructuredAgentSessionHostCapabilityState(
    remote ? target : null,
    BOTS_GROUP_ROOM_MARKS_RUNTIME_CAPABILITY,
    true
  )
  return group !== undefined && (!remote || capability === 'supported')
}

export function useBotGroupMarks(
  group: BotGroup | undefined,
  threadId: string | undefined,
  isVisible: boolean
): BotGroupMarks | null {
  const supported = useBotGroupRoomTools(group)
  const groupId = group?.id
  const hostId = group?.hostId
  const room = `${hostId}:${groupId}:${threadId ?? ''}`
  const [read, setRead] = useState<{
    room: string
    byPost: ReadonlyMap<string, BotGroupPostMark>
  } | null>(null)
  useEffect(() => {
    if (!supported || !groupId || !hostId || !isVisible) {
      return
    }
    let request = 0
    let closed = false
    const refresh = () => {
      request += 1
      const current = request
      void readBotGroupMarks((after) =>
        callBotRpc<BotGroupMarksPage>({ hostId }, 'bots.groups.marks', { groupId, threadId, after })
      )
        .then((marks) => {
          if (!closed && current === request) {
            setRead({ room, byPost: new Map(marks.map((mark) => [mark.postId, mark])) })
          }
        })
        .catch((error: unknown) => console.warn('[bot-groups] could not read reactions', error))
    }
    refresh()
    const stop = onBotsChanged(
      (_host, scope) => {
        if (botGroupRoomConcerned(scope, groupId)) {
          refresh()
        }
      },
      hostId,
      { kinds: ['groups'] }
    )
    return () => {
      closed = true
      stop()
    }
  }, [supported, groupId, hostId, threadId, room, isVisible])
  const byPost = read?.room === room ? read.byPost : NONE
  const react = useCallback(
    (postId: string, emoji: string) => {
      if (!groupId || !hostId) {
        return
      }
      const remove = byPost
        .get(postId)
        ?.reactions.some(
          (reaction) => reaction.emoji === emoji && reaction.by.some((actor) => actor.id === null)
        )
      void callBotRpc({ hostId }, 'bots.groups.react', {
        groupId,
        postId,
        emoji,
        ...(remove ? { remove } : {})
      }).catch((error: unknown) => toast.error(botErrorText(error)))
    },
    [groupId, hostId, byPost]
  )
  const edit = useCallback(
    async (postId: string, text: string) => {
      if (groupId && hostId) {
        await callBotRpc({ hostId }, 'bots.groups.editPost', { groupId, postId, text })
      }
    },
    [groupId, hostId]
  )
  const openThread = useMemo(
    () =>
      group && !threadId
        ? (postId: string) =>
            void startBotGroupThread(group, undefined, undefined, postId).catch((error: unknown) =>
              toast.error(botErrorText(error))
            )
        : null,
    [group, threadId]
  )
  return useMemo(
    () => (supported && groupId ? { groupId, threadId, byPost, react, edit, openThread } : null),
    [supported, groupId, threadId, byPost, react, edit, openThread]
  )
}

/** A turn's rows without its prompt, closed by its answer and any edit of it. */
export function useBotGroupTurnMessages(
  conversation: readonly NativeChatMessage[],
  { operationId, answer, reply }: Pick<BotGroupTurn, 'operationId' | 'answer' | 'reply'>
): NativeChatMessage[] {
  const edit = useContext(BotGroupMarksContext)?.byPost.get(operationId)?.edit?.text
  return useMemo(() => {
    const rows = conversation.filter((message) => message.role !== 'user')
    const answered = withBotGroupTurnAnswer(rows, { operationId, answer, reply })
    return withBotGroupTurnEdit(answered, operationId, edit)
  }, [conversation, operationId, answer, reply, edit])
}
