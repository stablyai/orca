import { describe, expect, it, vi } from 'vitest'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { CodexComposerPredictions } from './codex-composer-predictions'

const sample = { responseId: 'resp-1', text: 'Continue to step two' }

function setup(request: CodexAppServerConnection['request'] = vi.fn(async () => sample)) {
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
  const notify = (method: string, turnId = 'turn-9'): void =>
    predictions.observe(session, {
      sessionId: 'session-1',
      threadId: 'thread-1',
      method,
      params: { turn: { id: turnId, status: 'completed' } }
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
      expect.objectContaining({ timeoutMs: 45_000 })
    )
  })

  it('samples each turn once when its completion is replayed, and a later turn again', async () => {
    const { request, predictions, notify } = setup()
    predictions.interestChanged('session-1', true)

    notify('turn/completed')
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledTimes(1)
    })
    notify('turn/completed')
    expect(request).toHaveBeenCalledTimes(1)

    notify('turn/started', 'turn-10')
    notify('turn/completed', 'turn-10')
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledTimes(2)
    })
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

  it('cancels only the sample still in flight when a new turn starts', async () => {
    let sampleId = 0
    const request = vi.fn<CodexAppServerConnection['request']>((method, _params, options) => {
      if (method !== 'thread/sample') {
        return Promise.resolve({})
      }
      options?.onRequestId?.(++sampleId)
      // The first sample finishes; the second is still running when the next turn starts.
      return sampleId === 1 ? Promise.resolve(sample) : new Promise(() => {})
    })
    const { setPromptSuggestion, predictions, notify } = setup(request)
    predictions.interestChanged('session-1', true)
    notify('turn/completed')
    await vi.waitFor(() => {
      expect(setPromptSuggestion).toHaveBeenCalledWith({ id: 'resp-1', text: sample.text })
    })

    notify('turn/started')
    notify('turn/completed')
    notify('turn/started')

    expect(request.mock.calls.filter(([method]) => method === 'thread/sample/cancel')).toEqual([
      ['thread/sample/cancel', { requestId: 2 }]
    ])
  })
})
