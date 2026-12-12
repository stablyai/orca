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
// A cold process can spend Codex's whole 30 s bound starting up; the next try runs warm. Capped per
// turn so a failing Codex is never asked again and again for the same turn.
const MAX_SAMPLES_PER_TURN = 2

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
  /** The sample in flight, so an idle stop can wait for it instead of discarding its reply. */
  inFlight?: Promise<void>
  /** The turn the last sample was for and how many tries it took, so a failed one can retry once. */
  tries?: { turnId: string; count: number }
  /** A reply that came while only a send was pending; shown if that send starts no turn. */
  held?: { turnId: string; suggestion: { id: string; text: string } }
  unsupported?: true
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
  // Chats someone has opened in this app run: only their hidden turns are worth a sample before an
  // idle stop, so chats nobody reads (workers, say) never pay for one.
  private readonly everRead = new Set<string>()
  // Per process: a relaunch re-learns whether its Codex supports sampling.
  private readonly states = new WeakMap<CodexSession, PredictionState>()

  constructor(
    private readonly sessions: ReadonlyMap<string, CodexSession>,
    private readonly deps: () => Pick<
      CodexStructuredSessionAdapterDeps,
      'promptSuggestions' | 'logger'
    >
  ) {}

  readonly interestChanged = (sessionId: string, wanted: boolean): void => {
    if (!wanted) {
      this.readers.delete(sessionId)
      return
    }
    this.readers.add(sessionId)
    this.everRead.add(sessionId)
    this.resumeUnread(sessionId)
  }

  /**
   * A dispatch held back the sample of a turn that finished while one was in flight; with no
   * further event to wake it, an attached reader would never see that turn's suggestion.
   * A reply that came during a send is shown only if the provider rejected it: an accepted send
   * can settle before its `turn/started` is read, and that turn makes the reply stale.
   */
  readonly dispatchSettled = (
    sessionId: string,
    session: CodexSession,
    startedNoTurn: boolean
  ): void => {
    const state = this.states.get(session)
    const held = state?.held
    if (state) {
      state.held = undefined
    }
    // A send from a process since replaced leaves the replacement's state alone.
    if (this.sessions.get(sessionId) !== session) {
      return
    }
    // A turn that finished after the held one is sampled next instead.
    const latest = state?.sourceTurnId === held?.turnId && state?.unreadTurnId === undefined
    if (held && startedNoTurn && latest && isIdle(session)) {
      session.events?.setPromptSuggestion?.(held.suggestion)
    }
    if (this.readers.has(sessionId)) {
      this.resumeUnread(sessionId)
    }
  }

  private resumeUnread(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    const state = session && this.states.get(session)
    if (session && state?.unreadTurnId && !state.inFlight && isIdle(session)) {
      this.sampleForReader(sessionId, session, state, state.unreadTurnId)
    }
  }

  /**
   * Before an idle stop ends the process that holds a hidden turn, sample it once so the chat still
   * shows that turn's suggestion when it is opened again; delivery keeps it past the process.
   * Also waits for a sample already in flight, whose reply the stop would otherwise discard.
   */
  readonly beforeIdleStop = (sessionId: string): Promise<void> | undefined => {
    const session = this.sessions.get(sessionId)
    const state = session && this.states.get(session)
    if (!session || !state) {
      return undefined
    }
    if (!state.inFlight && !this.wantsSampleBeforeStop(sessionId, session, state)) {
      return undefined
    }
    return this.settleBeforeStop(sessionId, session, state)
  }

  /** Waits for a sample in flight, then samples the hidden turn while a try is left. */
  private async settleBeforeStop(
    sessionId: string,
    session: CodexSession,
    state: PredictionState
  ): Promise<void> {
    for (;;) {
      if (state.inFlight) {
        await state.inFlight
        continue
      }
      if (!this.wantsSampleBeforeStop(sessionId, session, state) || !state.unreadTurnId) {
        return
      }
      this.startSample(sessionId, session, state, state.unreadTurnId)
    }
  }

  private wantsSampleBeforeStop(
    sessionId: string,
    session: CodexSession,
    state: PredictionState
  ): boolean {
    return (
      state.unreadTurnId !== undefined &&
      this.everRead.has(sessionId) &&
      this.sessions.get(sessionId) === session &&
      isIdle(session) &&
      !state.unsupported &&
      (this.deps().promptSuggestions?.() ?? false)
    )
  }

  observe(session: CodexSession, event: NotificationEvent): void {
    if (event.threadId !== session.threadId) {
      return
    }
    const state = this.stateFor(session)
    if (event.method === 'turn/started') {
      state.sourceTurnId = null
      state.unreadTurnId = undefined
      state.tries = undefined
      state.held = undefined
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
    if (!this.readers.has(sessionId) || state.inFlight) {
      // A sample in flight settles first; a failed one leaves its turn here to retry.
      state.unreadTurnId = turnId
      return
    }
    this.startSample(sessionId, session, state, turnId)
  }

  private startSample(
    sessionId: string,
    session: CodexSession,
    state: PredictionState,
    turnId: string
  ): void {
    state.unreadTurnId = undefined
    state.held = undefined
    state.sourceTurnId = turnId
    const count = state.tries?.turnId === turnId ? state.tries.count + 1 : 1
    state.tries = { turnId, count }
    const tracked: Promise<void> = this.sample(sessionId, session, state, turnId).finally(() => {
      if (state.inFlight !== tracked) {
        return
      }
      state.inFlight = undefined
      // A turn that finished meanwhile, or a failed one with a try left, goes next while read.
      const pending = state.unreadTurnId
      if (pending && this.readers.has(sessionId) && this.sessions.get(sessionId) === session) {
        if (isIdle(session) && !state.unsupported && (this.deps().promptSuggestions?.() ?? false)) {
          this.startSample(sessionId, session, state, pending)
        }
      }
    })
    state.inFlight = tracked
  }

  private async sample(
    sessionId: string,
    session: CodexSession,
    state: PredictionState,
    turnId: string
  ): Promise<void> {
    let result: unknown
    try {
      result = await session.connection.request(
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
        { timeoutMs: SAMPLE_TIMEOUT_MS }
      )
    } catch (error) {
      // Codex before 0.164 has no `thread/sample`; stop asking that process.
      if (isCodexMethodRefusal(error)) {
        state.unsupported = true
        return
      }
      const tries = state.tries?.turnId === turnId ? state.tries.count : MAX_SAMPLES_PER_TURN
      // Still the latest turn: keep it pending so the next reader or idle stop tries once more.
      const retry = state.sourceTurnId === turnId && tries < MAX_SAMPLES_PER_TURN
      if (retry && state.unreadTurnId === undefined) {
        state.unreadTurnId = turnId
      }
      this.deps().logger?.warn('sampling a prompt suggestion failed', {
        scope: 'codex-composer-predictions',
        sessionId,
        error,
        turnId,
        tries,
        retry
      })
      return
    }
    const suggestion = readSampleText(result)
    // A send, a new turn or a relaunch since the request makes the guess stale. A reader that left
    // meanwhile still gets it: delivery keeps the latest one and restates it when a reader opens.
    if (!suggestion || state.sourceTurnId !== turnId || this.sessions.get(sessionId) !== session) {
      return
    }
    if (!isIdle(session)) {
      // Only a pending send stands in the way: keep the reply until it settles.
      if (session.dispatchPending && !session.ended && (session.activeTurnIds?.size ?? 0) === 0) {
        state.held = { turnId, suggestion }
      }
      return
    }
    session.events?.setPromptSuggestion?.(suggestion)
  }

  private stateFor(session: CodexSession): PredictionState {
    let state = this.states.get(session)
    if (!state) {
      state = { sourceTurnId: null }
      this.states.set(session, state)
    }
    return state
  }
}
