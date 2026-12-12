import { describe, expect, it, vi } from 'vitest'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { CodexComposerPredictions } from './codex-composer-predictions'

const sample = { responseId: 'resp-1', text: 'Continue to step two' }

function setup(request = vi.fn(async () => sample)) {
  const setPromptSuggestion = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: predictions reads only these session fields.
  const session = {
    threadId: 'thread-1',
    ended: false,
    dispatchPending: false,
    activeTurnIds: new Set<string>(),
    connection: { request },
    events: { setPromptSuggestion }
  } as unknown as CodexSession
  const predictions = new CodexComposerPredictions(new Map([['session-1', session]]), () => ({
    promptSuggestions: () => true
  }))
  const notify = (method: string): void =>
    predictions.observe(session, {
      sessionId: 'session-1',
      threadId: 'thread-1',
      method,
      params: { turn: { id: 'turn-9', status: 'completed' } }
    })
  return { request, setPromptSuggestion, predictions, notify }
}

describe('Codex composer predictions', () => {
  it('samples a turn that finished hidden once, when the chat is shown again', async () => {
    const { request, setPromptSuggestion, predictions, notify } = setup()

    notify('turn/completed')
    expect(request).not.toHaveBeenCalled()

    predictions.interestChanged('session-1', true)
    await vi.waitFor(() => {
      expect(setPromptSuggestion).toHaveBeenCalledWith({ id: 'resp-1', text: sample.text })
    })
    predictions.interestChanged('session-1', false)
    predictions.interestChanged('session-1', true)

    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(
      'thread/sample',
      expect.objectContaining({ threadId: 'thread-1', expectedTurnId: 'turn-9' }),
      { timeoutMs: 45_000 }
    )
  })

  it('keeps the suggestion when the chat is hidden again before the sample replies', async () => {
    let reply: (value: typeof sample) => void = () => {}
    const { setPromptSuggestion, predictions, notify } = setup(
      vi.fn(() => new Promise<typeof sample>((resolve) => (reply = resolve)))
    )
    notify('turn/completed')
    predictions.interestChanged('session-1', true)
    predictions.interestChanged('session-1', false)

    reply(sample)
    await vi.waitFor(() => {
      expect(setPromptSuggestion).toHaveBeenCalledWith({ id: 'resp-1', text: sample.text })
    })
  })

  it('does not sample a hidden turn once a newer one has started', () => {
    const { request, predictions, notify } = setup()
    notify('turn/completed')
    notify('turn/started')
    predictions.interestChanged('session-1', true)

    expect(request).not.toHaveBeenCalled()
  })

  it('samples a hidden turn once before an idle stop in a chat that was opened, and keeps it', async () => {
    const { request, setPromptSuggestion, predictions, notify } = setup()
    predictions.interestChanged('session-1', true)
    predictions.interestChanged('session-1', false)
    notify('turn/completed')
    expect(request).not.toHaveBeenCalled()

    await predictions.beforeIdleStop('session-1')
    expect(setPromptSuggestion).toHaveBeenCalledWith({ id: 'resp-1', text: sample.text })

    // Coming back, or a second stop, asks nothing more for the same turn.
    expect(predictions.beforeIdleStop('session-1')).toBeUndefined()
    predictions.interestChanged('session-1', true)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('never samples before an idle stop in a chat nobody opened', () => {
    const { request, predictions, notify } = setup()
    notify('turn/completed')

    expect(predictions.beforeIdleStop('session-1')).toBeUndefined()
    expect(request).not.toHaveBeenCalled()
  })

  it('waits for a sample already in flight before an idle stop instead of asking again', async () => {
    let reply: (value: typeof sample) => void = () => {}
    const { request, setPromptSuggestion, predictions, notify } = setup(
      vi.fn(() => new Promise<typeof sample>((resolve) => (reply = resolve)))
    )
    notify('turn/completed')
    predictions.interestChanged('session-1', true)
    predictions.interestChanged('session-1', false)

    const stopping = predictions.beforeIdleStop('session-1')
    expect(stopping).toBeDefined()
    reply(sample)
    await stopping
    expect(setPromptSuggestion).toHaveBeenCalledWith({ id: 'resp-1', text: sample.text })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('does not sample before an idle stop once a newer turn started or suggestions are off', () => {
    const started = setup()
    started.predictions.interestChanged('session-1', true)
    started.predictions.interestChanged('session-1', false)
    started.notify('turn/completed')
    started.notify('turn/started')
    expect(started.predictions.beforeIdleStop('session-1')).toBeUndefined()

    let enabled = true
    const request = vi.fn(async () => sample)
    const setPromptSuggestion = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: predictions reads only these session fields.
    const session = {
      threadId: 'thread-1',
      ended: false,
      dispatchPending: false,
      activeTurnIds: new Set<string>(),
      connection: { request },
      events: { setPromptSuggestion }
    } as unknown as CodexSession
    const predictions = new CodexComposerPredictions(new Map([['session-1', session]]), () => ({
      promptSuggestions: () => enabled
    }))
    predictions.interestChanged('session-1', true)
    predictions.interestChanged('session-1', false)
    predictions.observe(session, {
      sessionId: 'session-1',
      threadId: 'thread-1',
      method: 'turn/completed',
      params: { turn: { id: 'turn-9', status: 'completed' } }
    })
    enabled = false
    expect(predictions.beforeIdleStop('session-1')).toBeUndefined()
    expect(started.request).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  })
})
