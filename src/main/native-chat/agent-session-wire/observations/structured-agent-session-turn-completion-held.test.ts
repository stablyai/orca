import { expect, it } from 'vitest'
import type { AgentSessionTurnCompletionEvent } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentChildWorkLivenessCandidate } from '../../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import { StructuredAgentSessionTurnCompletionFeed } from './structured-agent-session-turn-completion-feed'

const location = { kind: 'local' } as const

function turn(
  id: string,
  running: boolean,
  { goalContinues = false, owesWork = false } = {}
): StructuredAgentSessionStatusState {
  const state = {
    latestRequest: {
      kind: 'turn',
      id,
      turnState: running ? 'running' : 'completed',
      outcome: running ? null : 'success',
      settledAt: running ? undefined : 1
    },
    owesWork,
    ...(goalContinues ? { goalContinues } : {}),
    pendingPromptIds: [],
    summary: { status: running || owesWork ? 'working' : 'idle' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the feed reads.
  return state as unknown as StructuredAgentSessionStatusState
}

function completionFeed() {
  const live: { workers: readonly AgentChildWorkLivenessCandidate[] } = { workers: [] }
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reads only params here.
    sessions: new Map([['chat', { params: { location } }]]) as never,
    now: () => 10,
    readStatusState: async () => null,
    readChildWork: () => live.workers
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
  let sequence = 0
  const observe = (state: StructuredAgentSessionStatusState) =>
    feed.observeProjection('chat', { epoch: 'e', sequence: (sequence += 1), state })
  return { live, ends, observe }
}

it('tells a held answer at its own end, once, to those who hear held ends, before a later quiet turn', () => {
  const { live, ends, observe } = completionFeed()
  const heard = ends(true)
  const plain = ends(false)

  observe(turn('answer', true))
  observe(turn('answer', true))
  // The answer ends while the worker it started still runs.
  live.workers = [{ kind: 'agent', state: 'working' }]
  observe(turn('answer', false))
  observe(turn('answer', false))
  expect({ heard: [...heard], plain: [...plain] }).toEqual({ heard: ['answer'], plain: [] })

  // The worker's mail wakes the chat while it still runs, and that turn ends quiet.
  observe(turn('mail', true))
  observe(turn('mail', false))
  // The worker finishes: everyone hears the newest end, those who heard it held don't hear it twice.
  live.workers = []
  observe(turn('mail', false))
  expect({ heard: [...heard], plain: [...plain] }).toEqual({
    heard: ['answer', 'mail'],
    plain: ['mail']
  })

  // A continuing goal's turns are not news until the goal ends: its later turns finish the answer.
  observe(turn('goal', true))
  observe(turn('goal', false, { goalContinues: true }))
  observe(turn('goal', false, { goalContinues: true, owesWork: true }))
  expect(heard.at(-1)).toBe('mail')

  // One who wasn't listening when an end was held still hears that end once the workers finish.
  observe(turn('late', true))
  live.workers = [{ kind: 'agent', state: 'working' }]
  observe(turn('late', false))
  const late = ends(true, 'late-listener')
  live.workers = []
  observe(turn('late', false))
  expect({ heard: heard.slice(-1), plain: plain.slice(-1), late }).toEqual({
    heard: ['late'],
    plain: ['late'],
    late: ['late']
  })
})

it('tells an answer that ends with a send still owed at its own end, once, to those who hear held ends', () => {
  const { ends, observe } = completionFeed()
  const heard = ends(true)
  const plain = ends(false)

  observe(turn('answer', true))
  // The answer ends with a worker's mail already handed over behind it: the chat still owes work.
  observe(turn('answer', false, { owesWork: true }))
  observe(turn('answer', false, { owesWork: true }))
  expect({ heard: [...heard], plain: [...plain] }).toEqual({ heard: ['answer'], plain: [] })

  // The mail's turn ends quiet: its end is news of its own, not the answer's.
  observe(turn('mail', true))
  observe(turn('mail', false))
  expect({ heard: [...heard], plain: [...plain] }).toEqual({
    heard: ['answer', 'mail'],
    plain: ['mail']
  })

  // The owed send is withdrawn before it runs: everyone else hears that end, held listeners not twice.
  observe(turn('next', true))
  observe(turn('next', false, { owesWork: true }))
  observe(turn('next', false))
  expect({ heard: heard.slice(2), plain: plain.slice(1) }).toEqual({
    heard: ['next'],
    plain: ['next']
  })
})
