import { useEffect, useEffectEvent, useReducer, useRef } from 'react'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { BotRef } from '@/lib/bot-hosts'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { botErrorText } from './bot-presentation'
import { botGroupRoomConcerned } from '../../../../shared/bots/bot-change-scope'
import {
  earlierBotGroupPage,
  readBotGroupTranscript,
  reduceBotGroupTranscript,
  type ReadRoom
} from '../../../../shared/bots/bot-group-transcript'

/** The room's transcript while visible: re-read on each host groups change that names this room (or
 *  names none), older pages on request.
 *  A thread's room is read when `threadId` is set. */
export function useBotGroupTranscript(
  group: BotRef | undefined,
  threadId: string | undefined,
  isVisible: boolean,
  setError: (message: string | null) => void
) {
  const [data, apply] = useReducer(reduceBotGroupTranscript, null)
  const earlier = useRef<ReturnType<typeof earlierBotGroupPage>>(null)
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
    earlier.current = earlierBotGroupPage(
      readRoom,
      apply,
      (error) => setError(botErrorText(error)),
      () => !closed
    )
    let request = 0
    const read = () => {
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
          }
        })
        .catch((error: unknown) => !closed && setError(botErrorText(error)))
    }
    read()
    const stopListening = onBotsChanged(
      (_host, scope) => {
        if (botGroupRoomConcerned(scope, groupId)) {
          read()
        }
      },
      hostId,
      { kinds: ['groups'] }
    )
    return () => {
      closed = true
      earlier.current = null
      stopListening()
    }
  }, [apply, groupId, hostId, threadId, isVisible, setError])
  const loadEarlier = () => earlier.current?.(active)
  return { data, apply, loadEarlier }
}
