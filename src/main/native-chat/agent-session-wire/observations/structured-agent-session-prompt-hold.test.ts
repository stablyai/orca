import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOST_TEST_LOCATION } from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  PROMPT_ATTENTION_HOLD_MS,
  SessionPromptHolds,
  type PromptHoldCallbacks
} from './structured-agent-session-prompt-hold'

afterEach(() => {
  vi.useRealTimers()
})

describe('SessionPromptHolds', () => {
  it('reports every prompt still pending when a coalesced hold ends', () => {
    vi.useFakeTimers()
    const pending = ['prompt-1', 'prompt-2', 'prompt-3']
    const reported: string[] = []
    const callbacks: PromptHoldCallbacks = {
      isCurrent: () => true,
      readSettled: () => null,
      readPrompts: () => new Set(pending),
      readAsksOnlyQuestions: () => false,
      readLatestState: () => {
        throw new Error('the test never settles a turn')
      },
      readTurnHold: () => null,
      broadcastPromptAware: (event) => {
        if (event.type === 'prompt') {
          reported.push(event.prompt.promptId)
        }
      }
    }
    const holds = new SessionPromptHolds(callbacks)

    holds.observe({
      sessionId: 'session-1',
      scope: HOST_TEST_LOCATION,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      raisedAt: 1,
      pendingPromptIds: pending,
      raised: pending,
      prompts: new Set(pending)
    })
    vi.advanceTimersByTime(PROMPT_ATTENTION_HOLD_MS)

    expect(reported).toEqual(pending)
    holds.clear()
  })
})
