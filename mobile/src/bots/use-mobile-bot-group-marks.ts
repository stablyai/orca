import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  readBotGroupMarks,
  type BotGroupPostMark
} from '../../../src/shared/bots/groups/bot-group-room-marks'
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

/** The room's reactions and edits, read again after each room read and each own change. An older host has none. */
export function useMobileBotGroupMarks(
  client: RpcClient,
  groupId: string,
  threadId: string | undefined,
  onPageRead: (listener: () => void) => () => void,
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
  const reload = useRef(() => {})
  useEffect(() => {
    if (!supported) {
      return
    }
    let closed = false
    let reading = false
    let again = false
    let shown = ''
    const load = () => {
      if (reading) {
        again = true
        return
      }
      reading = true
      void readBotGroupMarks(async (after) =>
        groupMarks.interpret(await groupMarks.request(client, { groupId, threadId, after }))
      )
        .then((marks) => {
          const json = JSON.stringify(marks)
          if (!closed && json !== shown) {
            shown = json
            setRead({ room, byPost: new Map(marks.map((mark) => [mark.postId, mark])) })
          }
        })
        .catch(() => undefined)
        .finally(() => {
          reading = false
          if (again && !closed) {
            again = false
            load()
          }
        })
    }
    load()
    reload.current = load
    const stop = onPageRead(load)
    return () => {
      closed = true
      stop()
    }
  }, [client, groupId, threadId, room, onPageRead, supported])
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
        .then((reply) => {
          groupReact.interpret(reply)
          reload.current()
        })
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
      reload.current()
    }
  }
}
