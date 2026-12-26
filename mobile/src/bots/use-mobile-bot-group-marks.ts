import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { BotGroupTranscript } from '../../../src/shared/bots/groups/bot-group-transcript'
import type { BotGroupPostMark } from '../../../src/shared/bots/groups/bot-group-room-marks'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { BOTS_GROUP_ROOM_MARKS_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { botFailureMessage } from './core/bot-failure-message'
import { groupEditPost, groupMarks, groupNewThread, groupReact } from './bot-group-operations'

/** `editText`: your own words as sent; absent, the post isn't yours to edit. */
export type MobileBotGroupPostMenu = {
  postId: string
  editText?: string
  /** False on a turn that ended with no reply, which a thread can't lead with. */
  opensThread?: boolean
}

export type MobileBotGroupMarks = {
  /** Opens a post's menu; null on a computer whose Orca is older than it. */
  openMenu: ((post: MobileBotGroupPostMenu) => void) | null
  byPost: ReadonlyMap<string, BotGroupPostMark>
  react: (postId: string, emoji: string) => void
  /** Opens a post's thread, starting it if it has none; null inside a thread. */
  openThread: ((postId: string) => void) | null
}

export const MobileBotGroupMarksContext = createContext<MobileBotGroupMarks | null>(null)

const NONE: ReadonlyMap<string, BotGroupPostMark> = new Map()

export function useMobileBotGroupPostMark(postId: string): BotGroupPostMark | undefined {
  return useContext(MobileBotGroupMarksContext)?.byPost.get(postId)
}

/** The room's reactions and edits, read again with each room page. An older host has none. */
export function useMobileBotGroupMarks(
  client: RpcClient,
  groupId: string,
  threadId: string | undefined,
  data: BotGroupTranscript | null,
  openRoom: (threadId: string) => void,
  onError: (message: string) => void
): {
  marks: MobileBotGroupMarks
  supported: boolean
  edit: (postId: string, text: string) => Promise<void>
  post: MobileBotGroupPostMenu | null
  closePost: () => void
} {
  const supported = useRouteCapability(BOTS_GROUP_ROOM_MARKS_RUNTIME_CAPABILITY)
  const room = `${groupId}:${threadId ?? ''}`
  const [read, setRead] = useState<{
    room: string
    byPost: ReadonlyMap<string, BotGroupPostMark>
  } | null>(null)
  useEffect(() => {
    if (!data || !supported) {
      return
    }
    let closed = false
    const load = async () => {
      const { marks } = groupMarks.interpret(
        await groupMarks.request(client, { groupId, ...(threadId ? { threadId } : {}) })
      )
      if (!closed) {
        setRead({ room, byPost: new Map(marks.map((mark) => [mark.postId, mark])) })
      }
    }
    void load().catch(() => undefined)
    return () => {
      closed = true
    }
  }, [client, groupId, threadId, room, data, supported])
  const byPost = read?.room === room ? read.byPost : NONE
  const react = useCallback(
    (postId: string, emoji: string) => {
      const remove = byPost
        .get(postId)
        ?.reactions.some(
          (reaction) => reaction.emoji === emoji && reaction.by.some((actor) => actor.id === null)
        )
      void groupReact
        .request(client, { groupId, postId, emoji, ...(remove ? { remove } : {}) })
        .then((reply) => groupReact.interpret(reply))
        .catch((error: unknown) => onError(String(error)))
    },
    [byPost, client, groupId, onError]
  )
  const [post, setPost] = useState<MobileBotGroupPostMenu | null>(null)
  const openThread = useMemo(
    () =>
      threadId
        ? null
        : (rootPostId: string) =>
            void groupNewThread
              .request(client, { groupId, rootPostId })
              .then((reply) => openRoom(groupNewThread.interpret(reply).threadId))
              .catch((error: unknown) => onError(botFailureMessage(error) ?? String(error))),
    [client, groupId, threadId, openRoom, onError]
  )
  const marks = useMemo(
    () => ({ byPost, react, openThread, openMenu: supported ? setPost : null }),
    [byPost, react, openThread, supported]
  )
  return {
    marks,
    supported,
    post,
    closePost: () => setPost(null),
    edit: async (postId, text) => {
      groupEditPost.interpret(await groupEditPost.request(client, { groupId, postId, text }))
    }
  }
}
