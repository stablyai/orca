import { describe, expect, it, vi } from 'vitest'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { CodexComposerPredictions } from './codex-composer-predictions'

const sample = { responseId: 'resp-1', text: 'Continue to step two' }
const timeout = Object.assign(new Error('codex app-server thread/sample exceeded 30000ms'), {})

function setup(request: ReturnType<typeof vi.fn>) {
  const setPromptSuggestion = vi.fn()
  const warn = vi.fn()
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
    promptSuggestions: () => true,
    logger: { warn, error: vi.fn() }
  }))
  const notify = (method: string, turnId = 'turn-9'): void =>
    predictions.observe(session, {
      sessionId: 'session-1',
      threadId: 'thread-1',
      method,
      params: { turn: { id: turnId, status: 'completed' } }
    })
  return { setPromptSuggestion, warn, predictions, notify }
}

function openedThenHidden(predictions: CodexComposerPredictions): void {
  predictions.interestChanged('session-1', true)
  predictions.interestChanged('session-1', false)
}

describe('Codex composer predictions after a failed sample', () => {
  it('tries a hidden turn once more before an idle stop when the first sample fails', async () => {
    const request = vi.fn().mockRejectedValueOnce(timeout).mockResolvedValueOnce(sample)
    const { setPromptSuggestion, warn, predictions, notify } = setup(request)
    openedThenHidden(predictions)
    notify('turn/completed')

    await predictions.beforeIdleStop('session-1')

    expect(request).toHaveBeenCalledTimes(2)
    expect(setPromptSuggestion).toHaveBeenCalledWith({ id: 'resp-1', text: sample.text })
    expect(warn).toHaveBeenCalledWith(
      'sampling a prompt suggestion failed',
      expect.objectContaining({ turnId: 'turn-9', tries: 1, retry: true })
    )
  })

  it('stops after two failed samples for the same turn and shows no suggestion', async () => {
    const request = vi.fn().mockRejectedValue(timeout)
    const { setPromptSuggestion, warn, predictions, notify } = setup(request)
    openedThenHidden(predictions)
    notify('turn/completed')

    await predictions.beforeIdleStop('session-1')
    expect(predictions.beforeIdleStop('session-1')).toBeUndefined()
    predictions.interestChanged('session-1', true)

    expect(request).toHaveBeenCalledTimes(2)
    expect(setPromptSuggestion).not.toHaveBeenCalled()
    expect(warn).toHaveBeenLastCalledWith(
      'sampling a prompt suggestion failed',
      expect.objectContaining({ tries: 2, retry: false })
    )
  })

  it('retries a failed sample when the reader comes back, not before', async () => {
    const request = vi.fn().mockRejectedValueOnce(timeout).mockResolvedValueOnce(sample)
    const { setPromptSuggestion, predictions, notify } = setup(request)
    notify('turn/completed')
    predictions.interestChanged('session-1', true)
    predictions.interestChanged('session-1', false)
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(request).toHaveBeenCalledTimes(1)

    predictions.interestChanged('session-1', true)
    await vi.waitFor(() => {
      expect(setPromptSuggestion).toHaveBeenCalledWith({ id: 'resp-1', text: sample.text })
    })
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('does not retry a failed sample once a newer turn started', async () => {
    let fail: (error: Error) => void = () => {}
    const request = vi.fn(() => new Promise((_, reject) => (fail = reject)))
    const { predictions, notify } = setup(request)
    openedThenHidden(predictions)
    notify('turn/completed')
    const stopping = predictions.beforeIdleStop('session-1')
    notify('turn/started')
    fail(timeout)
    await stopping

    expect(request).toHaveBeenCalledTimes(1)
  })

  it('samples a turn that finished while an older sample was in flight, after it settles', async () => {
    const replies: ((value: typeof sample) => void)[] = []
    const request = vi.fn(() => new Promise<typeof sample>((resolve) => replies.push(resolve)))
    const { setPromptSuggestion, predictions, notify } = setup(request)
    predictions.interestChanged('session-1', true)
    notify('turn/completed', 'turn-9')
    notify('turn/started', 'turn-10')
    notify('turn/completed', 'turn-10')
    expect(request).toHaveBeenCalledTimes(1)

    replies[0]?.({ responseId: 'resp-old', text: 'Old guess' })
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    expect(request).toHaveBeenLastCalledWith(
      'thread/sample',
      expect.objectContaining({ expectedTurnId: 'turn-10' }),
      { timeoutMs: 45_000 }
    )
    replies[1]?.(sample)
    await vi.waitFor(() => {
      expect(setPromptSuggestion).toHaveBeenLastCalledWith({ id: 'resp-1', text: sample.text })
    })
    expect(setPromptSuggestion).not.toHaveBeenCalledWith({ id: 'resp-old', text: 'Old guess' })
  })
})
