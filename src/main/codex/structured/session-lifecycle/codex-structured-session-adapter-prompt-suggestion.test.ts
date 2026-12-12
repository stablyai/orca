import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-outcome'
import type { CodexComposerPredictions } from '../turns/codex-composer-predictions'
import { CodexStructuredSessionAdapter } from './codex-structured-session-adapter'
import type { CodexSession } from './codex-structured-session-state'

const turnStart = vi.hoisted(() => {
  const state: { finish: ((outcome: AgentSessionDispatchOutcome) => void) | null } = {
    finish: null
  }
  return state
})

vi.mock('../turns/codex-structured-turn-start', () => ({
  dispatchCodexTurn: () =>
    new Promise<AgentSessionDispatchOutcome>((resolve) => (turnStart.finish = resolve))
}))
vi.mock('../turns/codex-structured-message-options', () => ({
  prepareCodexMessageDispatch: async (_session: unknown, input: unknown) => input
}))

const SESSION = 'session-1'
const THREAD = 'thread-1'

function setup() {
  const replies: ((value: { responseId: string; text: string }) => void)[] = []
  const request = vi.fn(
    () => new Promise<{ responseId: string; text: string }>((resolve) => replies.push(resolve))
  )
  const setPromptSuggestion = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch and predictions read only these session fields.
  const session = {
    threadId: THREAD,
    ended: false,
    dispatchPending: false,
    activeTurnIds: new Set<string>(),
    fence: 1,
    acquisitionGeneration: 1,
    reportedOptions: { reportedPermissionMode: 'default' },
    connection: { request },
    events: { setPromptSuggestion }
  } as unknown as CodexSession
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: vi.fn(),
    promptSuggestions: () => true,
    requestTimeoutMs: 1_000
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: seeds the adapter's live session the way an acquisition would.
  const internals = adapter as unknown as {
    sessions: Map<string, CodexSession>
    predictions: CodexComposerPredictions
  }
  internals.sessions.set(SESSION, session)
  // The adapter forwards each admitted notification to its predictions, as `emit` does.
  const notify = (method: string, turnId: string): void =>
    internals.predictions.observe(session, {
      sessionId: SESSION,
      threadId: THREAD,
      method,
      params: { turn: { id: turnId, status: 'completed' } }
    })
  return { adapter, request, replies, setPromptSuggestion, notify }
}

describe('Codex prompt suggestion around a dispatch', () => {
  it('samples a turn held back by a dispatch once that dispatch settles, for an attached reader', async () => {
    const { adapter, request, replies, setPromptSuggestion, notify } = setup()
    adapter.promptSuggestionInterestChanged(SESSION, true)

    notify('turn/completed', 'turn-a')
    expect(request).toHaveBeenCalledTimes(1)
    notify('turn/started', 'turn-b')
    notify('turn/completed', 'turn-b')
    expect(request).toHaveBeenCalledTimes(1)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked dispatch reads no input fields.
    const dispatching = adapter.dispatch({ sessionId: SESSION } as Parameters<
      CodexStructuredSessionAdapter['dispatch']
    >[0])
    await vi.waitFor(() => expect(turnStart.finish).not.toBeNull())
    replies[0]?.({ responseId: 'resp-a', text: 'About turn A' })
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a minimal outcome; the adapter only returns it.
    turnStart.finish?.({ state: 'rejected' } as AgentSessionDispatchOutcome)
    await dispatching
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    expect(request).toHaveBeenLastCalledWith(
      'thread/sample',
      expect.objectContaining({ expectedTurnId: 'turn-b' }),
      expect.anything()
    )

    replies[1]?.({ responseId: 'resp-b', text: 'About turn B' })
    await vi.waitFor(() =>
      expect(setPromptSuggestion).toHaveBeenLastCalledWith({ id: 'resp-b', text: 'About turn B' })
    )
  })

  it('keeps a reply that arrived during a send the provider rejected, since no turn started', async () => {
    const { adapter, request, replies, setPromptSuggestion, notify } = setup()
    adapter.promptSuggestionInterestChanged(SESSION, true)
    notify('turn/completed', 'turn-a')
    expect(request).toHaveBeenCalledTimes(1)

    const dispatching = startDispatch(adapter)
    await vi.waitFor(() => expect(turnStart.finish).not.toBeNull())
    replies[0]?.({ responseId: 'resp-a', text: 'About turn A' })
    await Promise.resolve()
    expect(setPromptSuggestion).not.toHaveBeenCalledWith({ id: 'resp-a', text: 'About turn A' })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a minimal outcome; the adapter only returns it.
    turnStart.finish?.({ state: 'rejected' } as AgentSessionDispatchOutcome)
    await dispatching
    expect(setPromptSuggestion).toHaveBeenLastCalledWith({ id: 'resp-a', text: 'About turn A' })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('drops a reply that arrived during a send that started a turn', async () => {
    const { adapter, request, replies, setPromptSuggestion, notify } = setup()
    adapter.promptSuggestionInterestChanged(SESSION, true)
    notify('turn/completed', 'turn-a')
    expect(request).toHaveBeenCalledTimes(1)

    const dispatching = startDispatch(adapter)
    await vi.waitFor(() => expect(turnStart.finish).not.toBeNull())
    replies[0]?.({ responseId: 'resp-a', text: 'About turn A' })
    await Promise.resolve()

    // The accept can settle before `turn/started` is read; the held reply must not flash meanwhile.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a minimal outcome; the adapter only returns it.
    turnStart.finish?.({ state: 'admitted' } as AgentSessionDispatchOutcome)
    await dispatching
    notify('turn/started', 'turn-b')
    expect(setPromptSuggestion).not.toHaveBeenCalledWith({ id: 'resp-a', text: 'About turn A' })
  })
})

function startDispatch(adapter: CodexStructuredSessionAdapter) {
  turnStart.finish = null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked dispatch reads no input fields.
  return adapter.dispatch({ sessionId: SESSION } as Parameters<
    CodexStructuredSessionAdapter['dispatch']
  >[0])
}
