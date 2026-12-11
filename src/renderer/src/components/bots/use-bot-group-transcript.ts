import { useEffect, useEffectEvent, useReducer, useRef } from 'react'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { BotRef } from '@/lib/bot-hosts'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { botGroupRoomConcerned } from '../../../../shared/bots/bot-change-scope'
import { botGroupTurnReplyText } from '../../../../shared/bots/bot-group'
import {
  earlierBotGroupPage,
  readBotGroupTranscript,
  reduceBotGroupTranscript,
  type BotGroupTranscript,
  type BotGroupTranscriptAction,
  type ReadRoom
} from '../../../../shared/bots/bot-group-transcript'

const EMPTY_HISTORY_KEYS: ReadonlySet<string> = new Set()

type BotGroupTranscriptState = {
  data: BotGroupTranscript | null
  historyReplyKeys: ReadonlySet<string>
}

const INITIAL_STATE: BotGroupTranscriptState = {
  data: null,
  historyReplyKeys: EMPTY_HISTORY_KEYS
}

function collectPageReplyKeys(page: BotGroupTranscript): string[] {
  const keys: string[] = []
  for (const message of page.messages) {
    if (message.author.kind === 'bot' && message.turns.length === 0) {
      keys.push(`msg:${message.id}`)
    }
    for (const turn of message.turns) {
      if (botGroupTurnReplyText(turn.reply, turn.answer)) {
        keys.push(`turn:${turn.operationId}`)
      }
    }
  }
  for (const posted of page.replies ?? []) {
    if (botGroupTurnReplyText(posted.turn.reply, posted.turn.answer)) {
      keys.push(`turn:${posted.turn.operationId}`)
    }
  }
  return keys
}

function reduceBotGroupTranscriptWithProvenance(
  state: BotGroupTranscriptState,
  action: BotGroupTranscriptAction
): BotGroupTranscriptState {
  const nextData = reduceBotGroupTranscript(state.data, action)
  if (nextData === state.data) {
    return state
  }
  if (!nextData) {
    return INITIAL_STATE
  }
  if (
    state.data &&
    (nextData.group.id !== state.data.group.id || nextData.group.hostId !== state.data.group.hostId)
  ) {
    return { data: nextData, historyReplyKeys: EMPTY_HISTORY_KEYS }
  }
  if (action.kind === 'earlier') {
    const keys = collectPageReplyKeys(action.page)
    if (keys.length === 0) {
      return { ...state, data: nextData }
    }
    const nextKeys = new Set(state.historyReplyKeys)
    for (const key of keys) {
      nextKeys.add(key)
    }
    return { data: nextData, historyReplyKeys: nextKeys }
  }
  return { ...state, data: nextData }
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
  const [state, apply] = useReducer(reduceBotGroupTranscriptWithProvenance, INITIAL_STATE)
  const { data, historyReplyKeys } = state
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
    earlier.current = earlierBotGroupPage(readRoom, apply, setError, () => !closed)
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
        .catch((error: unknown) => !closed && setError(String(error)))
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
  return { data, historyReplyKeys, apply, loadEarlier }
}
