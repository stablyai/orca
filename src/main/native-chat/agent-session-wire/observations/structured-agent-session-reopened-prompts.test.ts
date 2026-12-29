import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionTurnCompletionFeedDeps } from './structured-agent-session-turn-completion-feed'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import { TurnCompletionSubscriberRegistry } from './structured-agent-session-turn-completion-subscribers'
import { HOST_TEST_LOCATION } from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { PROMPT_ATTENTION_HOLD_MS } from './structured-agent-session-prompt-hold'
import { ReopenedPrompts } from './structured-agent-session-reopened-prompts'

const SESSION = 'session-1'
const STATE: StructuredAgentSessionStatusState = {
  summary: { status: 'attention', latestPrompt: 'q' },
  latestRequest: {
    kind: 'turn',
    id: 'turn-1',
    turnState: 'running',
    outcome: null,
    settledAt: undefined
  },
  owesWork: true,
  pendingPromptIds: ['prompt-1', 'prompt-2']
}

afterEach(() => {
  vi.useRealTimers()
})

describe('ReopenedPrompts', () => {
  it('asks again every prompt that was open when the agent came back', () => {
    vi.useFakeTimers()
    const subscribers = new TurnCompletionSubscriberRegistry()
    const broadcast = vi.spyOn(subscribers, 'broadcast')
    const deps: () => Pick<
      StructuredAgentSessionTurnCompletionFeedDeps,
      'sessions' | 'now'
    > = () => ({
      sessions: new Map([
        [
          SESSION,
          {
            journal: { cursor: () => ({ epoch: 'epoch-1', sequence: 1 }) },
            params: { location: HOST_TEST_LOCATION },
            child: { phase: 'ready' }
          }
        ]
      ]),
      now: () => 123
    })
    const reopened = new ReopenedPrompts(subscribers, { isStopped: () => false }, deps)

    reopened.observe(
      {
        scope: HOST_TEST_LOCATION,
        sessionId: SESSION,
        journalCursor: { epoch: 'epoch-1', sequence: 1 }
      },
      STATE
    )
    reopened.askAgain(SESSION)
    vi.advanceTimersByTime(PROMPT_ATTENTION_HOLD_MS)

    expect(
      broadcast.mock.calls.map(([event, source]) => [
        event.type === 'prompt' ? event.prompt.promptId : event.type,
        source
      ])
    ).toEqual([
      ['prompt-1', 'reopened'],
      ['prompt-2', 'reopened']
    ])
    reopened.clear()
  })
})
