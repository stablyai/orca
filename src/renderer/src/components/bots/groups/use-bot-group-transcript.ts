import { useCallback, useEffect, useEffectEvent, useReducer, useRef } from 'react'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { botErrorText } from '../core/bot-presentation'
import { botGroupRoomConcerned } from '../../../../../shared/bots/core/bot-change-scope'
import {
  earlierBotGroupPage,
  readBotGroupTranscript,
  reduceBotGroupTranscript,
  type BotGroupTranscript,
  type ReadRoom
} from '../../../../../shared/bots/groups/bot-group-transcript'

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
  group: BotGroup | undefined,
  threadId: string | undefined,
  isVisible: boolean,
  setError: (message: string | null) => void
) {
  const groupId = group?.id
  const hostId = group?.hostId
  const cacheKey = roomCacheKey(hostId, groupId, threadId)
  const [data, apply] = useReducer(reduceBotGroupTranscript, cacheKey, readCachedTranscript)
  const awaited = useRef<(() => boolean) | null>(null)
  const [asked, ask] = useReducer((count: number) => count + 1, 0)
  const earlier = useRef<ReturnType<typeof earlierBotGroupPage>>(null)
  // The tab ID survives a new main chat. Do not paint the old cached page while reading the new seats.
  const mainSeat = !threadId ? group?.members[0]?.sessionId : undefined
  const sameRoom =
    data !== null &&
    data.group.id === groupId &&
    data.group.hostId === hostId &&
    (threadId !== undefined ||
      data.group.revision >= (group?.revision ?? 0) ||
      data.group.members[0]?.sessionId === mainSeat)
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
      earlier.current = awaited.current = null
      stopListening()
    }
  }, [apply, groupId, hostId, threadId, mainSeat, isVisible, setError])
  const stopLoading = useCallback(() => {
    awaited.current = null
  }, [])
  const loadEarlier = () => earlier.current?.(active)
  const loadOn = useEffectEvent(() => {
    if (awaited.current?.() || !active?.hasEarlier) {
      awaited.current = null
    } else if (awaited.current) {
      const target = awaited.current
      // A page the room had moved past changes nothing, so the next one is asked for here.
      void loadEarlier()?.then(
        (taken) => awaited.current === target && (taken ? ask() : stopLoading())
      )
    }
  })
  useEffect(() => loadOn(), [active, asked])
  /** Loads earlier pages, each once the last is drawn, until `reached` or the room's start. */
  const loadEarlierUntil = useCallback((reached: () => boolean) => {
    awaited.current = reached
    ask()
  }, [])
  return { data: active, apply, loadEarlier, loadEarlierUntil, stopLoading }
}
