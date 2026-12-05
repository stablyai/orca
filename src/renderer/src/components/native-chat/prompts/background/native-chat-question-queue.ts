import type {
  AgentSessionPendingBlockingQuestion,
  AgentSessionStatusSummary
} from '../../../../../../shared/agent-session/agent-session-wire'

export type NativeChatQuestionRef = AgentSessionPendingBlockingQuestion & {
  hostKey: string
  sessionId: string
  epoch?: string
}

type QuestionQueueState = {
  headKey: string | null
  dismissed: ReadonlyMap<string, NativeChatQuestionRef>
}

export const EMPTY_NATIVE_CHAT_QUESTION_QUEUE: QuestionQueueState = {
  headKey: null,
  dismissed: new Map()
}

export function nativeChatQuestionSessionKey({
  hostKey,
  sessionId
}: Pick<NativeChatQuestionRef, 'hostKey' | 'sessionId'>): string {
  return JSON.stringify([hostKey, sessionId])
}

export function nativeChatQuestionKey(question: NativeChatQuestionRef): string {
  return JSON.stringify([question.hostKey, question.sessionId, question.epoch, question.itemId])
}

/** Only a live journal listing, or the row's deletion, retires a question; release or lost contact does not. */
export function isNativeChatQuestionRetired(
  question: NativeChatQuestionRef,
  summary: AgentSessionStatusSummary | undefined,
  observation: 'live' | 'unverifiable'
): boolean {
  if (!summary) {
    return true // The feed removes rows only on explicit host deletion.
  }
  const refs = summary.pendingBlockingQuestions
  return (
    observation === 'live' &&
    Array.isArray(refs) &&
    (summary.blockingQuestionEpoch !== question.epoch ||
      !refs.some((ref) => ref?.itemId === question.itemId))
  )
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : Number(a > b)
}

export function reconcileNativeChatQuestionQueue<T extends NativeChatQuestionRef>(
  state: QuestionQueueState,
  candidates: readonly T[],
  {
    visibleSessions,
    overlayOpen,
    isRetired
  }: {
    visibleSessions: ReadonlySet<string>
    overlayOpen: boolean
    isRetired: (question: NativeChatQuestionRef) => boolean
  }
): { state: QuestionQueueState; queue: T[] } {
  let dismissed = state.dismissed
  if ([...dismissed.values()].some(isRetired)) {
    dismissed = new Map([...dismissed].filter(([, question]) => !isRetired(question)))
  }
  const unique = new Map<string, T>()
  for (const question of candidates) {
    const key = nativeChatQuestionKey(question)
    if (dismissed.has(key) || visibleSessions.has(nativeChatQuestionSessionKey(question))) {
      continue
    }
    const previous = unique.get(key)
    if (!previous || question.revision > previous.revision) {
      unique.set(key, question)
    }
  }
  const queue = [...unique.values()].sort(
    (a, b) =>
      a.observedAt - b.observedAt ||
      compareId(a.hostKey, b.hostKey) ||
      compareId(a.sessionId, b.sessionId) ||
      compareId(a.itemId, b.itemId) ||
      compareId(a.epoch ?? '', b.epoch ?? '')
  )
  const retainedIndex =
    state.headKey === null
      ? -1
      : queue.findIndex((question) => nativeChatQuestionKey(question) === state.headKey)
  if (retainedIndex > 0) {
    queue.unshift(...queue.splice(retainedIndex, 1))
  }
  const retainedHeadKey = retainedIndex >= 0 ? state.headKey : null
  const headKey = !overlayOpen && queue[0] ? nativeChatQuestionKey(queue[0]) : retainedHeadKey
  return {
    state:
      dismissed === state.dismissed && headKey === state.headKey ? state : { headKey, dismissed },
    queue: overlayOpen ? [] : queue
  }
}

export function dismissNativeChatQuestions(
  state: QuestionQueueState,
  questions: readonly NativeChatQuestionRef[]
): QuestionQueueState {
  const dismissed = new Map(state.dismissed)
  for (const question of questions) {
    dismissed.set(nativeChatQuestionKey(question), question)
  }
  return { ...state, dismissed }
}
