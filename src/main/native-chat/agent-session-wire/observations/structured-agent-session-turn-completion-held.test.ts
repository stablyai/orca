import { expect, it } from 'vitest'
import type { AgentSessionTurnCompletionEvent } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentChildWorkLivenessCandidate } from '../../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import { StructuredAgentSessionTurnCompletionFeed } from './structured-agent-session-turn-completion-feed'

const location = { kind: 'local' } as const

function turn(
  id: string,
  running: boolean,
  goalContinues = false
): StructuredAgentSessionStatusState {
  const state = {
    latestRequest: {
      kind: 'turn',
      id,
      turnState: running ? 'running' : 'completed',
      outcome: running ? null : 'success',
      settledAt: running ? undefined : 1
    },
    owesWork: false,
    ...(goalContinues ? { goalContinues } : {}),
    pendingPromptIds: [],
    summary: { status: running ? 'working' : 'idle' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the feed reads.
  return state as unknown as StructuredAgentSessionStatusState
}

it('tells a held answer at its own end, once, to those who hear held ends, before a later quiet turn', () => {
  let workers: readonly AgentChildWorkLivenessCandidate[] = []
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reads only params here.
    sessions: new Map([['chat', { params: { location } }]]) as never,
    now: () => 10,
    readStatusState: async () => null,
    readChildWork: () => workers
  })
  const ends = (held: boolean, id = held ? 'held' : 'plain') => {
    const seen: string[] = []
    feed.subscribe({
      id,
      includePrompts: true,
      ...(held ? { includeHeld: true } : {}),
      emit: (event: AgentSessionTurnCompletionEvent) => {
        if (event.type === 'completion') {
          seen.push(event.completion.turnId)
        }
      }
    })
    return seen
  }
  const heard = ends(true)
  const plain = ends(false)
  let sequence = 0
  const observe = (state: StructuredAgentSessionStatusState) =>
    feed.observeProjection('chat', { epoch: 'e', sequence: (sequence += 1), state })

  observe(turn('answer', true))
  observe(turn('answer', true))
  // The answer ends while the worker it started still runs.
  workers = [{ kind: 'agent', state: 'working' }]
  observe(turn('answer', false))
  observe(turn('answer', false))
  expect({ heard: [...heard], plain: [...plain] }).toEqual({ heard: ['answer'], plain: [] })

  // The worker's mail wakes the chat while it still runs, and that turn ends quiet.
  observe(turn('mail', true))
  observe(turn('mail', false))
  // The worker finishes: everyone hears the newest end, those who heard it held don't hear it twice.
  workers = []
  observe(turn('mail', false))
  expect({ heard: [...heard], plain: [...plain] }).toEqual({
    heard: ['answer', 'mail'],
    plain: ['mail']
  })

  // A continuing goal's turns are not news until the goal ends: its later turns finish the answer.
  observe(turn('goal', true))
  observe(turn('goal', false, true))
  expect(heard.at(-1)).toBe('mail')

  // One who wasn't listening when an end was held still hears that end once the workers finish.
  observe(turn('late', true))
  workers = [{ kind: 'agent', state: 'working' }]
  observe(turn('late', false))
  const late = ends(true, 'late-listener')
  workers = []
  observe(turn('late', false))
  expect({ heard: heard.slice(-1), plain: plain.slice(-1), late }).toEqual({
    heard: ['late'],
    plain: ['late'],
    late: ['late']
  })
})

it('holds a usage-limit failure during an automatic account switch and announces only if it stays', () => {
  let held = true
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reads only params here.
    sessions: new Map([['chat', { params: { location } }]]) as never,
    now: () => 10,
    readStatusState: async () => null,
    readChildWork: () => [],
    switchHoldsEnd: () => held
  })
  const seen: { id: string; outcome: string; kind?: string }[] = []
  for (const [subId, includeHeld] of [
    ['plain', false],
    ['held', true]
  ] as const) {
    feed.subscribe({
      id: subId,
      includePrompts: true,
      ...(includeHeld ? { includeHeld: true } : {}),
      emit: (event: AgentSessionTurnCompletionEvent) => {
        if (event.type === 'completion') {
          seen.push({
            id: `${subId}:${event.completion.turnId}`,
            outcome: event.completion.outcome,
            kind: event.completion.failure?.kind
          })
        }
      }
    })
  }
  let sequence = 0
  const failedTurn = (id: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the feed reads.
    ({
      latestRequest: {
        kind: 'turn',
        id,
        turnState: 'completed',
        outcome: 'failure',
        settledAt: 1
      },
      owesWork: false,
      pendingPromptIds: [],
      turnFailure: { kind: 'usageLimitReached', text: 'Usage limit reached' },
      summary: { status: 'idle' }
    }) as unknown as StructuredAgentSessionStatusState
  const observe = (state: StructuredAgentSessionStatusState, cutTurnId?: string) =>
    feed.observeProjection('chat', {
      epoch: 'e',
      sequence: (sequence += 1),
      state,
      usageLimitCut: cutTurnId
        ? { turnItemId: cutTurnId, resetsAt: 100, chain: 0, fence: 1, turnEndedAt: 10 }
        : null
    })

  // Baseline on a running turn, then hit a usage limit while a switch takes over and continues.
  observe(turn('moved-turn', true))
  observe(failedTurn('moved-turn'), 'moved-turn')
  expect(seen).toEqual([])
  observe(turn('continued-turn', true))
  expect(seen).toEqual([])

  // Hit a usage limit whose switch stays: held at first, then released with the same turnId/failure.
  observe(failedTurn('stays-turn'), 'stays-turn')
  expect(seen).toEqual([])
  held = false
  feed.observeProjection('chat', {
    epoch: 'e',
    sequence,
    state: failedTurn('stays-turn'),
    usageLimitCut: { turnItemId: 'stays-turn', resetsAt: 100, chain: 0, fence: 1, turnEndedAt: 10 }
  })
  expect(seen).toEqual([
    { id: 'plain:stays-turn', outcome: 'failure', kind: 'usageLimitReached' },
    { id: 'held:stays-turn', outcome: 'failure', kind: 'usageLimitReached' }
  ])

  // Switching off: announced in the same observe.
  seen.length = 0
  observe(turn('off-turn', true))
  observe(failedTurn('off-turn'), 'off-turn')
  expect(seen).toEqual([
    { id: 'plain:off-turn', outcome: 'failure', kind: 'usageLimitReached' },
    { id: 'held:off-turn', outcome: 'failure', kind: 'usageLimitReached' }
  ])
})
