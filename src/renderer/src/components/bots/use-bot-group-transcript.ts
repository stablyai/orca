import { useCallback, useEffect, useEffectEvent, useReducer, useRef, useState } from 'react'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { BotRef } from '@/lib/bot-hosts'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { botGroupRoomConcerned } from '../../../../shared/bots/bot-change-scope'
import {
  earlierBotGroupPage,
  readBotGroupTranscript,
  reduceBotGroupTranscript,
  type ReadRoom
} from '../../../../shared/bots/bot-group-transcript'
import type { BotGroupReplyReveal } from './bot-group-reply-reveal'

/** The room's transcript while visible: re-read on each host groups change that names this room (or
 *  names none), older pages on request.
 *  A thread's room is read when `threadId` is set. */
export function useBotGroupTranscript(
  group: BotRef | undefined,
  threadId: string | undefined,
  isVisible: boolean,
  setError: (message: string | null) => void,
  replyReveal: BotGroupReplyReveal | null = null
) {
  const [data, apply] = useReducer(reduceBotGroupTranscript, null)
  const [readForReveal, setReadForReveal] = useState<BotGroupReplyReveal | null>(null)
  const earlier = useRef<ReturnType<typeof earlierBotGroupPage>>(null)
  const readLatest = useRef<((forReveal: BotGroupReplyReveal | null) => void) | null>(null)
  const pendingReveal = useRef<BotGroupReplyReveal | null>(null)
  const groupId = group?.id
  const hostId = group?.hostId
  const sameRoom = data?.group.id === groupId && data?.group.hostId === hostId
  const active = sameRoom && data?.messages.at(-1)?.threadId === threadId ? data : null
  const roomData = useEffectEvent(() => active)
  useEffect(() => {
    if (!groupId || !hostId || !isVisible) {
      return
    }
    const ref = { hostId, id: groupId }
    let closed = false
    const readRoom: ReadRoom = (query) =>
      callBotGroupRpc(ref, 'bots.groups.read', { groupId, threadId, ...query })
    earlier.current = earlierBotGroupPage(readRoom, apply, setError, () => !closed)
    let request = 0
    const read = (forReveal: BotGroupReplyReveal | null) => {
      if (forReveal) {
        pendingReveal.current = forReveal
      }
      const current = ++request
      void readBotGroupTranscript(
        readRoom,
        roomData(),
        undefined,
        () => !closed && request === current
      )
        .then((page) => {
          if (!closed && request === current) {
            apply({ kind: 'recent', page })
            setError(null)
            if (pendingReveal.current) {
              const acknowledged = pendingReveal.current
              pendingReveal.current = null
              setReadForReveal(acknowledged)
            }
          }
        })
        .catch((error: unknown) => {
          if (!closed && request === current) {
            setError(String(error))
            if (pendingReveal.current) {
              const acknowledged = pendingReveal.current
              pendingReveal.current = null
              setReadForReveal(acknowledged)
            }
          }
        })
    }
    readLatest.current = read
    read(null)
    const stopListening = onBotsChanged(
      (_host, scope) => {
        if (botGroupRoomConcerned(scope, groupId)) {
          read(null)
        }
      },
      hostId,
      { kinds: ['groups'] }
    )
    return () => {
      closed = true
      earlier.current = null
      readLatest.current = null
      stopListening()
    }
  }, [apply, groupId, hostId, threadId, isVisible, setError])
  useEffect(() => {
    if (replyReveal && isVisible) {
      readLatest.current?.(replyReveal)
    }
  }, [replyReveal, isVisible])
  const earlierSequence = active?.hasEarlier ? active.messages[0]?.sequence : undefined
  const loadEarlierPage = useCallback(async (): Promise<void> => {
    await earlier.current?.(active)
  }, [active])
  const loadEarlier = () => {
    void loadEarlierPage()
  }
  return { data, apply, loadEarlier, loadEarlierPage, earlierSequence, readForReveal }
}
