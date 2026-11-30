import { useEffect, useReducer, useRef, useState } from 'react'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { BotRef } from '@/lib/bot-hosts'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { botGroupRoomConcerned } from '../../../../shared/bots/bot-change-scope'
import {
  reduceBotGroupTranscript,
  type BotGroupTranscript
} from '../../../../shared/bots/bot-group-transcript'

function readPage(
  group: BotRef,
  threadId: string | undefined,
  beforeSequence?: number
): Promise<BotGroupTranscript> {
  return callBotGroupRpc(group, 'bots.groups.read', {
    groupId: group.id,
    threadId,
    beforeSequence
  })
}

/** The room's transcript while visible: re-read on each host groups change that names this room (or
 *  names none), older pages on request.
 *  A thread's room is read when `threadId` is set. */
export function useBotGroupTranscript(
  group: BotRef | undefined,
  threadId: string | undefined,
  isVisible: boolean
) {
  const [data, apply] = useReducer(reduceBotGroupTranscript, null)
  const [readError, setReadError] = useState<string | null>(null)
  const [earlierError, setEarlierError] = useState<string | null>(null)
  const pagination = useRef({ request: 0 })
  const groupId = group?.id
  const hostId = group?.hostId
  useEffect(() => {
    if (!groupId || !hostId || !isVisible) {
      return
    }
    const ref = { hostId, id: groupId }
    const earlierReads = pagination.current
    let closed = false
    let request = 0
    const read = () => {
      const current = ++request
      setReadError(null)
      void readPage(ref, threadId)
        .then((page) => {
          if (!closed && request === current) {
            apply({ kind: 'recent', page })
            setReadError(null)
          }
        })
        .catch((error: unknown) => {
          if (!closed && request === current) {
            setReadError(String(error))
          }
        })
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
      earlierReads.request++
      stopListening()
    }
  }, [apply, groupId, hostId, threadId, isVisible])
  const loadEarlier = () => {
    if (data?.hasEarlier) {
      const earlierReads = pagination.current
      const current = ++earlierReads.request
      setEarlierError(null)
      void readPage(data.group, threadId, data.messages[0]?.sequence)
        .then((page) => {
          if (earlierReads.request === current) {
            apply({ kind: 'earlier', page })
          }
        })
        .catch((error: unknown) => {
          if (earlierReads.request === current) {
            setEarlierError(String(error))
          }
        })
    }
  }
  return { data, apply, loadEarlier, readError, earlierError }
}
