import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionTurnCompletionEvent } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentChildWorkLivenessCandidate } from '../../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import { StructuredAgentSessionTurnCompletionFeed } from './structured-agent-session-turn-completion-feed'

afterEach(() => {
  vi.useRealTimers()
})

type ObserveOptions = {
  settled?: 'success' | 'failure'
  turn?: string
  owesWork?: boolean
  asksOnlyQuestions?: boolean
  epoch?: string
  historical?: boolean
}

function statusState(
  pendingPromptIds: string[],
  options: ObserveOptions = {}
): StructuredAgentSessionStatusState {
  const id = options.turn ?? 'turn'
  const state = {
    latestRequest: options.settled
      ? { kind: 'turn', id, turnState: 'completed', outcome: options.settled }
      : { kind: 'turn', id, turnState: 'running', outcome: null },
    owesWork: options.owesWork === true,
    pendingPromptIds,
    summary: {
      status: pendingPromptIds.length > 0 ? 'attention' : options.settled ? 'idle' : 'working',
      ...(options.asksOnlyQuestions ? { attentionAsksOnlyQuestions: true } : {})
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture provides the exact fields the feed reads.
  return state as unknown as StructuredAgentSessionStatusState
}

function createHarness() {
  vi.useFakeTimers()
  let now = 100
  let workers: readonly AgentChildWorkLivenessCandidate[] = []
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: feed only reads params.location on session entries.
    sessions: new Map([['chat', { params: { location: { kind: 'local' } } }]]) as never,
    now: () => now,
    readStatusState: async () => null,
    readChildWork: () => workers
  })
  const listen = (includePrompts: boolean) => {
    const events: AgentSessionTurnCompletionEvent[] = []
    feed.subscribe({ id: `${includePrompts}`, includePrompts, emit: (event) => events.push(event) })
    return events
  }
  let sequence = 0
  const observe = (pendingPromptIds: string[], options: ObserveOptions = {}, at = sequence + 1) => {
    sequence = at
    now += 10
    feed.observeProjection(
      'chat',
      { epoch: options.epoch ?? 'e', sequence, state: statusState(pendingPromptIds, options) },
      options.historical ? { historical: true } : undefined
    )
  }
  return {
    feed,
    listen,
    observe,
    setWorkers: (next: readonly AgentChildWorkLivenessCandidate[]) => {
      workers = next
    }
  }
}

it('suppresses a prompt withdrawn inside the hold and alerts for one that survives with its raising cursor', () => {
  const { listen, observe } = createHarness()
  const desktop = listen(true)

  observe([])
  // Hook allows Bash before the hold expires, then a real plan review waits for the user.
  observe(['bash'])
  observe([])
  observe(['plan'])
  expect(desktop).toEqual([])

  vi.runOnlyPendingTimers()
  expect(desktop).toEqual([
    {
      type: 'prompt',
      prompt: {
        scope: { kind: 'local' },
        sessionId: 'chat',
        promptId: 'plan',
        journalCursor: { epoch: 'e', sequence: 4 },
        raisedAt: 140
      }
    }
  ])
})

it('uses surviving prompt metadata when a permission leaves inside the hold alongside a question', () => {
  const { listen, observe } = createHarness()
  const desktop = listen(true)

  observe([])
  observe(['bash', 'question'])
  observe(['question'], { asksOnlyQuestions: true })
  vi.runOnlyPendingTimers()

  expect(desktop).toEqual([
    {
      type: 'prompt',
      prompt: expect.objectContaining({ promptId: 'question', asksOnlyQuestions: true })
    }
  ])
})

it('re-raising a withdrawn prompt id alerts once with the fresh cursor, never the cancelled one', () => {
  const { listen, observe } = createHarness()
  const desktop = listen(true)

  observe([])
  observe(['bash'])
  observe([])
  observe(['bash'])
  vi.runOnlyPendingTimers()

  expect(desktop).toEqual([
    {
      type: 'prompt',
      prompt: expect.objectContaining({
        promptId: 'bash',
        journalCursor: { epoch: 'e', sequence: 4 },
        raisedAt: 140
      })
    }
  ])
})

it('delivers the settled completion to prompt-aware subscribers when its held prompt leaves inside the hold', () => {
  const { listen, observe } = createHarness()
  const desktop = listen(true)
  const legacy = listen(false)

  observe([])
  observe(['question'], { settled: 'success', asksOnlyQuestions: true })
  observe([], { settled: 'success' })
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

it('waits for running child workers before delivering an owed completion whose prompt left inside the hold', () => {
  const { listen, observe, setWorkers } = createHarness()
  const desktop = listen(true)

  setWorkers([{ kind: 'agent', state: 'working' }])
  observe([])
  observe(['bash'], { settled: 'success' })
  observe([], { settled: 'success' })
  vi.runOnlyPendingTimers()
  expect(desktop).toEqual([])

  setWorkers([])
  observe([], { settled: 'success' })
  expect(desktop).toEqual([
    {
      type: 'completion',
      completion: expect.objectContaining({ turnId: 'turn', outcome: 'success' })
    }
  ])
})

it('drops an owed completion when queued work starts and ignores prompts from a failed turn', () => {
  const { listen, observe } = createHarness()
  const desktop = listen(true)

  observe([])
  observe(['stale'], { settled: 'failure', turn: 'first' })
  observe([], { turn: 'second' })
  observe(['question'], { settled: 'success', turn: 'second', asksOnlyQuestions: true })
  observe([], { settled: 'success', turn: 'second', owesWork: true })
  vi.runOnlyPendingTimers()

  expect(desktop).toEqual([
    {
      type: 'completion',
      completion: expect.objectContaining({ turnId: 'first', outcome: 'failure' })
    }
  ])
})

it('cancels held prompts on same-epoch rewind, historical reset, forget, and clear', () => {
  const { feed, listen, observe } = createHarness()
  const desktop = listen(true)

  observe([])
  observe(['p1'])
  observe(['p1'])
  observe(['p1'], {}, 2)
  vi.runOnlyPendingTimers()
  expect(desktop).toEqual([])

  observe(['p2'])
  observe(['p2'], { historical: true })
  vi.runOnlyPendingTimers()
  expect(desktop).toEqual([])

  observe(['p3'])
  feed.forget('chat')
  vi.runOnlyPendingTimers()
  expect(desktop).toEqual([])

  observe([])
  observe(['p4'])
  feed.clear()
  vi.runOnlyPendingTimers()
  expect(desktop).toEqual([])
})

it('cancels active holds and blocks new holds once prompt holds stop for shutdown', () => {
  const { feed, listen, observe } = createHarness()
  const desktop = listen(true)

  observe([])
  observe(['p1'], { settled: 'success' })
  feed.stopPromptHolds()
  expect(vi.getTimerCount()).toBe(0)

  // Flush-time journal updates neither flush prior owed completions nor arm new prompt holds.
  observe([], { settled: 'success' })
  observe(['p2'])
  feed.forget('chat')
  observe([])
  observe(['p3'])
  expect(vi.getTimerCount()).toBe(0)
  vi.runOnlyPendingTimers()
  expect(desktop).toEqual([])
})

it('keeps routed approvals quiet until unanswered, without holding a new question or replaying a settled prompt', async () => {
  const { feed, observe } = createHarness()
  const alerts: string[] = []
  const routed: string[] = []
  feed.subscribe({
    id: 'alerts',
    includePrompts: true,
    userNotifications: true,
    emit: (event) => {
      if (event.type === 'prompt') {
        alerts.push(event.prompt.promptId)
      }
    }
  })
  feed.subscribe({
    id: 'worker',
    includePrompts: true,
    routeWorkerPrompt: async (event) => {
      routed.push(event.prompt.promptId)
      return event.prompt.promptId !== 'person'
    },
    emit: () => {}
  })
  observe([])
  observe(['approved'])
  await vi.advanceTimersByTimeAsync(2000)
  expect(routed).toEqual(['approved'])
  expect(alerts).toEqual([])
  observe([])
  observe(['waiting'])
  await vi.advanceTimersByTimeAsync(2000)
  observe(['waiting', 'question'])
  await vi.advanceTimersByTimeAsync(2000)
  expect(alerts).toEqual(['question'])
  observe(['waiting'])
  await vi.advanceTimersByTimeAsync(60000)
  expect(alerts).toEqual(['question', 'waiting'])
  observe(['person'])
  await vi.advanceTimersByTimeAsync(2000)
  expect(alerts).toEqual(['question', 'waiting', 'person'])
  observe(['rewound'])
  await vi.advanceTimersByTimeAsync(2000)
  observe(['rewound'], {}, 1)
  await vi.advanceTimersByTimeAsync(61000)
  expect(alerts).toEqual(['question', 'waiting', 'person'])
  feed.clear()
})
