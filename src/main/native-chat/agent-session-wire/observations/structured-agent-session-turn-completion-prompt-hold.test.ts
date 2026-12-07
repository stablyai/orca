import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionTurnCompletionEvent } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import { StructuredAgentSessionTurnCompletionFeed } from './structured-agent-session-turn-completion-feed'

afterEach(() => {
  vi.useRealTimers()
})

function asking(
  pendingPromptIds: string[],
  options: { settled?: boolean; asksOnlyQuestions?: boolean } = {}
): StructuredAgentSessionStatusState {
  const state = {
    latestRequest: options.settled
      ? { kind: 'turn', id: 'turn', turnState: 'completed', outcome: 'success' }
      : { kind: 'turn', id: 'turn', turnState: 'running', outcome: null },
    owesWork: false,
    pendingPromptIds,
    summary: {
      status: pendingPromptIds.length > 0 ? 'attention' : options.settled ? 'idle' : 'working',
      ...(options.asksOnlyQuestions ? { attentionAsksOnlyQuestions: true } : {})
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the feed reads.
  return state as unknown as StructuredAgentSessionStatusState
}

function hold() {
  vi.useFakeTimers()
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reads only params here.
    sessions: new Map([['chat', { params: { location: { kind: 'local' } } }]]) as never,
    now: () => 10,
    readStatusState: async () => null,
    readChildWork: () => []
  })
  const heard = (includePrompts: boolean) => {
    const events: AgentSessionTurnCompletionEvent[] = []
    feed.subscribe({ id: `${includePrompts}`, includePrompts, emit: (event) => events.push(event) })
    return events
  }
  let sequence = 0
  const observe = (pendingPromptIds: string[], options?: Parameters<typeof asking>[1]) =>
    feed.observeProjection('chat', {
      epoch: 'e',
      sequence: (sequence += 1),
      state: asking(pendingPromptIds, options)
    })
  return { heard, observe }
}

it('raises a prompt still pending after the hold, never one a PermissionRequest hook allowed first', () => {
  const { heard, observe } = hold()
  const desktop = heard(true)

  observe([])
  // Claude asks Orca about Bash, then withdraws the request once the user's own hook allowed it.
  observe(['bash'])
  observe([])
  // A plan review waits on the person.
  observe(['plan'])
  vi.runOnlyPendingTimers()

  expect(
    desktop.map((event) =>
      event.type === 'prompt'
        ? { promptId: event.prompt.promptId, sequence: event.prompt.journalCursor?.sequence }
        : event.type
    )
  ).toEqual([{ promptId: 'plan', sequence: 4 }])
})

it('ends a settled turn for prompt-aware subscribers when its held prompt leaves inside the hold', () => {
  const { heard, observe } = hold()
  const desktop = heard(true)
  const legacy = heard(false)

  observe([])
  // The turn ends waiting on a question, which is answered before the hold ends.
  observe(['question'], { settled: true, asksOnlyQuestions: true })
  observe([], { settled: true })
  vi.runOnlyPendingTimers()

  expect(desktop).toEqual([
    {
      type: 'completion',
      completion: expect.objectContaining({ turnId: 'turn', outcome: 'success' })
    }
  ])
  expect(desktop[0]).not.toHaveProperty('completion.awaitingUser')
  expect(legacy.filter((event) => event.type === 'completion')).toHaveLength(1)
})

it('names a question left after a withdrawn permission as a question', () => {
  const { heard, observe } = hold()
  const desktop = heard(true)

  observe([])
  observe(['bash', 'question'])
  // A hook allowed Bash; only the question still waits.
  observe(['question'], { asksOnlyQuestions: true })
  vi.runOnlyPendingTimers()

  expect(desktop).toEqual([
    {
      type: 'prompt',
      prompt: expect.objectContaining({ promptId: 'question', asksOnlyQuestions: true })
    }
  ])
})
