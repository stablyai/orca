import { useEffect } from 'react'
import type { BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import {
  nativeChatAnswerGivenBack,
  nativeChatAnswerQueued,
  nativeChatAnswerRecorded,
  type NativeChatAnswerOperation
} from '../../../../../shared/native-chat/input/questions/native-chat-ask-answer'
import { useNativeChatViewState } from '../../native-chat/pane/ownership/native-chat-view-memory'
import type { BotGroupSession } from './BotGroupSessionReader'

type HeldAnswer = NativeChatAnswerOperation & { promptKey: string }

const NO_ANSWERS: ReadonlyMap<string, HeldAnswer> = new Map()

/** Each member's posted answer, by session. A room stores a post before its member gets it, so the
 *  question stays held until delivery clears it or fails and gives it back. */
export function useBotGroupHeldAnswers(
  sessions: ReadonlyMap<string, Pick<BotGroupSession, 'submissions' | 'answerCards' | 'isWorking'>>,
  messages: readonly BotGroupMessage[]
): {
  holds: (sessionId: string, promptKey: string) => boolean
  /** The member's host holds the answer, so its question needs no card meanwhile. */
  recorded: (sessionId: string, promptKey: string) => boolean
  send: (
    sessionId: string,
    promptKey: string,
    post: () => Promise<BotGroupMessage | null>
  ) => Promise<void>
} {
  const [held, setHeld] = useNativeChatViewState('bot-group-answers', NO_ANSWERS)

  useEffect(() => {
    const queued = [...held].filter(
      ([sessionId, answer]) =>
        !answer.queued &&
        nativeChatAnswerQueued(answer.clientMessageId, sessions.get(sessionId)?.answerCards)
    )
    if (queued.length > 0) {
      setHeld((current) =>
        queued.reduce(
          (next, [sessionId, answer]) =>
            replaceAnswer(next, sessionId, answer, { ...answer, queued: true }),
          current
        )
      )
    }
  }, [held, sessions, setHeld])

  return {
    holds: (sessionId, promptKey) => {
      const answer = held.get(sessionId)
      const session = sessions.get(sessionId)
      if (!session || answer?.promptKey !== promptKey) {
        return false
      }
      return (
        !turnFailed(messages, answer.clientMessageId) &&
        !nativeChatAnswerGivenBack(answer, {
          submissions: session.submissions,
          queuedCards: session.answerCards,
          working: session.isWorking
        })
      )
    },
    recorded: (sessionId, promptKey) => {
      const answer = held.get(sessionId)
      return (
        answer?.promptKey === promptKey &&
        !turnFailed(messages, answer.clientMessageId) &&
        nativeChatAnswerRecorded(answer, sessions.get(sessionId)?.submissions ?? [])
      )
    },
    send: async (sessionId, promptKey, post) => {
      const sending: HeldAnswer = { promptKey, inFlight: true }
      setHeld((current) => new Map(current).set(sessionId, sending))
      const message = await post()
      const turn = message?.turns.find((candidate) => candidate.sessionId === sessionId)
      setHeld((current) =>
        replaceAnswer(
          current,
          sessionId,
          sending,
          turn && { promptKey, inFlight: false, clientMessageId: turn.operationId }
        )
      )
    }
  }
}

/** `current` unless `sessionId` still holds `from`, so a late settlement never drops a newer answer. */
function replaceAnswer(
  current: ReadonlyMap<string, HeldAnswer>,
  sessionId: string,
  from: HeldAnswer,
  to: HeldAnswer | undefined
): ReadonlyMap<string, HeldAnswer> {
  if (current.get(sessionId) !== from) {
    return current
  }
  const next = new Map(current)
  if (to) {
    next.set(sessionId, to)
  } else {
    next.delete(sessionId)
  }
  return next
}

function turnFailed(
  messages: readonly BotGroupMessage[],
  operationId: string | undefined
): boolean {
  return messages.some(({ turns }) =>
    turns.some(
      (turn) =>
        turn.operationId === operationId && (turn.error !== undefined || turn.revoked === true)
    )
  )
}
