import { useEffect, useEffectEvent, useReducer, useRef, useState } from 'react'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { BotRef } from '@/lib/bot-hosts'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { botErrorText } from './bot-presentation'
import { botGroupRoomConcerned } from '../../../../shared/bots/bot-change-scope'
import {
  earlierBotGroupPage,
  readBotGroupTranscript,
  reduceBotGroupTranscript,
  type BotGroupTranscript,
  type ReadRoom
} from '../../../../shared/bots/bot-group-transcript'

// Kept warm across tab switches so unmounting hidden rooms never flashes "Loading group…".
const MAX_CACHED_ROOM_TRANSCRIPTS = 16
const transcriptCache = new Map<string, BotGroupTranscript>()

function roomCacheKey(
  hostId: string | undefined,
  groupId: string | undefined,
  threadId: string | undefined
): string | null {
  return hostId && groupId ? `${hostId}:${groupId}:${threadId ?? ''}` : null
}

function readCachedTranscript(key: string | null): BotGroupTranscript | null {
  if (!key) {
    return null
  }
  const cached = transcriptCache.get(key)
  if (!cached) {
    return null
  }
  transcriptCache.delete(key)
  transcriptCache.set(key, cached)
  return cached
}

function writeCachedTranscript(key: string, transcript: BotGroupTranscript): void {
  transcriptCache.delete(key)
  transcriptCache.set(key, transcript)
  while (transcriptCache.size > MAX_CACHED_ROOM_TRANSCRIPTS) {
    const oldest = transcriptCache.keys().next().value
    if (oldest === undefined) {
      break
    }
    transcriptCache.delete(oldest)
  }
}

/** The room's transcript while visible: re-read on each host groups change that names this room (or
 *  names none), older pages on request.
 *  A thread's room is read when `threadId` is set. */
export function useBotGroupTranscript(
  group: BotRef | undefined,
  threadId: string | undefined,
  isVisible: boolean,
  setError: (message: string | null) => void
) {
  const groupId = group?.id
  const hostId = group?.hostId
  const cacheKey = roomCacheKey(hostId, groupId, threadId)
  const [data, apply] = useReducer(reduceBotGroupTranscript, cacheKey, readCachedTranscript)
  const [lastRead, setLastRead] = useState<{ room: string; error: string | null } | null>(null)
  const [attempt, retry] = useReducer((count: number) => count + 1, 0)
  const earlier = useRef<ReturnType<typeof earlierBotGroupPage>>(null)
  const sameRoom = data !== null && data.group.id === groupId && data.group.hostId === hostId
  const active =
    sameRoom && (data.messages.length === 0 || data.messages.at(-1)?.threadId === threadId)
      ? data
      : null
  const roomData = useEffectEvent(() => active)
  useEffect(() => {
    if (cacheKey && active) {
      writeCachedTranscript(cacheKey, active)
    }
  }, [cacheKey, active])
  useEffect(() => {
    if (!groupId || !hostId || !cacheKey || !isVisible) {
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
      const isCurrent = () => !closed && request === current
      void readBotGroupTranscript(readRoom, roomData(), undefined, isCurrent)
        .then((page) => {
          if (isCurrent()) {
            apply({ kind: 'recent', page })
            setLastRead({ room: cacheKey, error: null })
            setError(null)
          }
        })
        .catch((error: unknown) => {
          if (!isCurrent()) {
            return
          }
          const text = botErrorText(error)
          if (roomData()) {
            setError(text)
          } else {
            setLastRead({ room: cacheKey, error: text })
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
      earlier.current = null
      stopListening()
    }
  }, [apply, attempt, cacheKey, groupId, hostId, threadId, isVisible, setError])
  const loadEarlier = () => earlier.current?.(active)
  const retryRead = () => {
    setLastRead(null)
    retry()
  }
  const readError = lastRead?.room === cacheKey ? lastRead.error : null
  const isPreview = active !== null && lastRead?.room !== cacheKey
  return { data: active, apply, loadEarlier, readError, retryRead, isPreview }
}
