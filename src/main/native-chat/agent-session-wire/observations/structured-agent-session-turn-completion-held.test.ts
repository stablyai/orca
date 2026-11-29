import { expect, it } from 'vitest'
import type {
  AgentSessionTurnCompletion,
  AgentSessionTurnCompletionEvent
} from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentChildWorkLivenessCandidate } from '../../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import { StructuredAgentSessionTurnCompletionFeed } from './structured-agent-session-turn-completion-feed'

const location = { kind: 'local' } as const

function turn(
  id: string,
  running: boolean,
  {
    goalContinues = false,
    owesWork = false,
    outcome = 'success'
  }: { goalContinues?: boolean; owesWork?: boolean; outcome?: 'success' | 'failure' } = {}
): StructuredAgentSessionStatusState {
  const state = {
    latestRequest: {
      kind: 'turn',
      id,
      turnState: running ? 'running' : 'completed',
      outcome: running ? null : outcome,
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
  const told: Record<string, AgentSessionTurnCompletion[]> = {}
  const ends = (held: boolean, id = held ? 'held' : 'plain') => {
    const seen: string[] = []
    told[id] = []
    feed.subscribe({
      id,
      includePrompts: true,
      ...(held ? { includeHeld: true } : {}),
      emit: (event: AgentSessionTurnCompletionEvent) => {
        if (event.type === 'completion') {
          seen.push(event.completion.turnId)
          told[id]?.push(event.completion)
        }
      }
    })
    return seen
  }
  let sequence = 0
  const observe = (state: StructuredAgentSessionStatusState) =>
    feed.observeProjection('chat', { epoch: 'e', sequence: (sequence += 1), state })
  return { live, ends, observe, told }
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

it('marks only an end an owed send holds, and pins what its later revisions tell', () => {
  const { live, ends, observe, told } = completionFeed()
  ends(true)
  ends(false)
  const outcomes = (id: string) =>
    (told[id] ?? []).map((completion) => [
      completion.turnId,
      completion.outcome,
      completion.owedSendBehind ?? false
    ])

  // Held by running workers: no owed send, so its delivery mark is its own.
  observe(turn('workers', true))
  live.workers = [{ kind: 'agent', state: 'working' }]
  observe(turn('workers', false))
  live.workers = []
  // Held by an owed send: marked, so its listener reads whom it answered from its own rows.
  observe(turn('owed', true))
  observe(turn('owed', false, { owesWork: true }))
  expect(outcomes('held')).toEqual([
    ['workers', 'success', false],
    ['owed', 'success', true]
  ])

  // Its verdict revised to failure while the send is still owed: no one hears it yet.
  observe(turn('owed', false, { owesWork: true, outcome: 'failure' }))
  expect(outcomes('held')).toHaveLength(2)
  // The owed send withdrawn, the failure is the end everyone else hears; the held listener already
  // heard this turn end, and is not told it again.
  observe(turn('owed', false, { outcome: 'failure' }))
  expect(outcomes('held')).toHaveLength(2)
  // The workers' end, superseded by the next turn before they finished, never reached them.
  expect(outcomes('plain')).toEqual([['owed', 'failure', false]])
})
