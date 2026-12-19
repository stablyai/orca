import { isCodexMethodRefusal } from '../../app-server/codex-app-server-request-error'
import {
  readCodexTurnId,
  readCodexTurnStatus
} from '../../app-server/codex-structured-thread-facts'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { readPromptSuggestionText } from '../../../native-chat/agent-session-wire/publication/subscribers/agent-session-prompt-suggestion-text'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'

const NO_PREDICTION = 'NO_PREDICTION'
// Codex bounds a sample at 30 s itself; this only covers a reply that never comes.
const SAMPLE_TIMEOUT_MS = 45_000

const PREDICTION_PROMPT = [
  'Do not call any tools and do not continue the task.',
  'Write the message the user is most likely to send you next, worded the way they write to',
  'you: a short, direct request of at most 20 words. Prefer a concrete next step that follows',
  'from your last reply. Reply with only that message, no quotes or preamble.',
  `Reply ${NO_PREDICTION} only if the user has said they are done.`
].join(' ')

type PredictionState = {
  sourceTurnId: string | null
  /** A finished turn nobody was reading, sampled once a reader returns. */
  unreadTurnId?: string
  unsupported?: true
  /** Cancels the `thread/sample` requests still in flight, so a new turn can stop them. */
  sampleCancels: Set<() => void>
}

type NotificationEvent = {
  sessionId: string
  threadId: string
  method: string
  params: unknown
}

function readSampleText(result: unknown): { id: string; text: string } | null {
  const { responseId, text } = readRecord(result)
  const suggestion = readPromptSuggestionText(text)
  if (typeof responseId !== 'string' || !suggestion || suggestion === NO_PREDICTION) {
    return null
  }
  return { id: responseId, text: suggestion }
}

function isIdle(session: CodexSession): boolean {
  return !session.ended && !session.dispatchPending && (session.activeTurnIds?.size ?? 0) === 0
}

/** Asks Codex for its guess at the user's next prompt after each finished turn, once a reader shows it. */
export class CodexComposerPredictions {
  private readonly readers = new Set<string>()
  // Per process: a relaunch re-learns whether its Codex supports sampling.
  private readonly states = new WeakMap<CodexSession, PredictionState>()

  constructor(
    private readonly sessions: ReadonlyMap<string, CodexSession>,
    private readonly deps: () => Pick<CodexStructuredSessionAdapterDeps, 'promptSuggestions'>
  ) {}

  readonly interestChanged = (sessionId: string, wanted: boolean): void => {
    if (!wanted) {
      this.readers.delete(sessionId)
      return
    }
    this.readers.add(sessionId)
    const session = this.sessions.get(sessionId)
    const state = session && this.states.get(session)
    if (session && state?.unreadTurnId && isIdle(session)) {
      this.sampleForReader(sessionId, session, state, state.unreadTurnId)
    }
  }

  observe(session: CodexSession, event: NotificationEvent): void {
    if (event.threadId !== session.threadId) {
      return
    }
    const state = this.stateFor(session)
    if (event.method === 'turn/started') {
      state.sourceTurnId = null
      state.unreadTurnId = undefined
      for (const cancel of state.sampleCancels) {
        cancel()
      }
      state.sampleCancels.clear()
      session.events?.setPromptSuggestion?.(null)
      return
    }
    if (event.method !== 'turn/completed' || readCodexTurnStatus(event.params) !== 'completed') {
      return
    }
    const turnId = readCodexTurnId(event.params)
    if (turnId) {
      this.sampleForReader(event.sessionId, session, state, turnId)
    }
  }

  private sampleForReader(
    sessionId: string,
    session: CodexSession,
    state: PredictionState,
    turnId: string
  ): void {
    if (state.unsupported || !(this.deps().promptSuggestions?.() ?? false)) {
      return
    }
    if (!this.readers.has(sessionId)) {
      state.unreadTurnId = turnId
      return
    }
    state.unreadTurnId = undefined
    // A relay reattach replays spooled lines, so one turn's completion can arrive twice: sample
    // each turn once, whether or not the first sample found a suggestion.
    if (state.sourceTurnId === turnId) {
      return
    }
    state.sourceTurnId = turnId
    void this.sample(sessionId, session, state, turnId)
  }

  private async sample(
    sessionId: string,
    session: CodexSession,
    state: PredictionState,
    turnId: string
  ): Promise<void> {
    const { connection } = session
    let cancel: (() => void) | undefined
    let result: unknown
    try {
      result = await connection.request(
        'thread/sample',
        {
          threadId: session.threadId,
          expectedTurnId: turnId,
          prompt: PREDICTION_PROMPT,
          effort: 'low',
          threadSource: 'composer_predictions',
          turnTrigger: 'composer_predictions',
          responsesapiClientMetadata: { generation_trigger: 'composer_prediction' }
        },
        {
          timeoutMs: SAMPLE_TIMEOUT_MS,
          onRequestId: (requestId) => {
            cancel = () => {
              // Best effort: the late-result check still discards a sample that keeps running.
              void connection.request('thread/sample/cancel', { requestId }).catch(() => {})
            }
            state.sampleCancels.add(cancel)
          }
        }
      )
    } catch (error) {
      // Codex before 0.164 has no `thread/sample`; stop asking that process.
      if (isCodexMethodRefusal(error)) {
        state.unsupported = true
      }
      return
    } finally {
      if (cancel) {
        state.sampleCancels.delete(cancel)
      }
    }
    const suggestion = readSampleText(result)
    // A send, a new turn or a relaunch since the request makes the guess stale. A reader that left
    // meanwhile still gets it: delivery keeps the latest one and restates it when a reader opens.
    if (
      !suggestion ||
      state.sourceTurnId !== turnId ||
      this.sessions.get(sessionId) !== session ||
      !isIdle(session)
    ) {
      return
    }
    session.events?.setPromptSuggestion?.(suggestion)
  }

  private stateFor(session: CodexSession): PredictionState {
    let state = this.states.get(session)
    if (!state) {
      state = { sourceTurnId: null, sampleCancels: new Set() }
      this.states.set(session, state)
    }
    return state
  }
}
