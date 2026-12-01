import { useEffect, useReducer, useRef } from 'react'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { BotRef } from '@/lib/bot-hosts'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { botGroupRoomConcerned } from '../../../../shared/bots/bot-change-scope'
import {
  reduceBotGroupTranscript,
  type BotGroupTranscript,
  type BotGroupTranscriptAction
} from '../../../../shared/bots/bot-group-transcript'

type TranscriptContents = {
  data: BotGroupTranscript | null
  generation: number
  readError: string | null
  earlierError: string | null
}

const EMPTY_TRANSCRIPT: TranscriptContents = {
  data: null,
  generation: 0,
  readError: null,
  earlierError: null
}

type TranscriptState = TranscriptContents & { roomId: string; scope: string | null }

type TranscriptAction =
  | Exclude<BotGroupTranscriptAction, { kind: 'earlier' }>
  | (Extract<BotGroupTranscriptAction, { kind: 'earlier' }> & { generation: number })
  | { kind: 'scope'; roomId: string; scope: string | null }
  | { kind: 'readError'; error: string | null }
  | { kind: 'earlierError'; generation: number; error: string | null }

function reduceTranscript(state: TranscriptState, action: TranscriptAction): TranscriptState {
  switch (action.kind) {
    case 'scope':
      if (
        state.roomId !== action.roomId ||
        (action.scope !== null && state.scope !== action.scope)
      ) {
        return {
          ...EMPTY_TRANSCRIPT,
          roomId: action.roomId,
          scope: action.scope,
          generation: state.generation + 1
        }
      }
      // A missing catalog entry cannot answer reads, but the same open room can keep its history.
      return action.scope === null && (state.readError !== null || state.earlierError !== null)
        ? { ...state, readError: null, earlierError: null }
        : state
    case 'readError':
      return state.readError === action.error ? state : { ...state, readError: action.error }
    case 'earlierError':
      return state.generation === action.generation && state.earlierError !== action.error
        ? { ...state, earlierError: action.error }
        : state
    case 'earlier':
      if (state.generation !== action.generation) {
        return state
      }
      break
    case 'group':
    case 'recent':
    case 'sent':
      break
  }

  const data = reduceBotGroupTranscript(state.data, action)
  // An accepted replacement can no longer join a page requested from the old transcript.
  if (action.kind === 'recent' && data === action.page) {
    return { ...state, data, generation: state.generation + 1, earlierError: null }
  }
  return data === state.data ? state : { ...state, data }
}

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
  roomId: string,
  group: BotRef | undefined,
  threadId: string | undefined,
  isVisible: boolean
) {
  const groupId = group?.id
  const hostId = group?.hostId
  const scope = hostId && groupId ? JSON.stringify([hostId, groupId, threadId]) : null
  const [state, apply] = useReducer(reduceTranscript, { ...EMPTY_TRANSCRIPT, roomId, scope })
  const { data, generation, readError, earlierError } =
    state.roomId === roomId && (scope === null || state.scope === scope) ? state : EMPTY_TRANSCRIPT
  const pagination = useRef({ request: 0 })
  useEffect(() => {
    apply({ kind: 'scope', roomId, scope })
    if (!groupId || !hostId || !isVisible) {
      return
    }
    const ref = { hostId, id: groupId }
    const earlierReads = pagination.current
    let closed = false
    let request = 0
    const read = () => {
      const current = ++request
      apply({ kind: 'readError', error: null })
      void readPage(ref, threadId)
        .then((page) => {
          if (!closed && request === current) {
            apply({ kind: 'recent', page })
            apply({ kind: 'readError', error: null })
          }
        })
        .catch((error: unknown) => {
          if (!closed && request === current) {
            apply({ kind: 'readError', error: String(error) })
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
  }, [apply, groupId, hostId, threadId, isVisible, roomId, scope])
  const loadEarlier = () => {
    if (scope !== null && data?.hasEarlier) {
      const earlierReads = pagination.current
      const current = ++earlierReads.request
      apply({ kind: 'earlierError', generation, error: null })
      void readPage(data.group, threadId, data.messages[0]?.sequence)
        .then((page) => {
          if (earlierReads.request === current) {
            apply({ kind: 'earlier', page, generation })
          }
        })
        .catch((error: unknown) => {
          if (earlierReads.request === current) {
            apply({ kind: 'earlierError', generation, error: String(error) })
          }
        })
    }
  }
  return { data, apply, loadEarlier, readError, earlierError }
}
