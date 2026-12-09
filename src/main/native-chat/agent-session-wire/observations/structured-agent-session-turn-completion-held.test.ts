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

it("announces a switch-held failure once at release, after a later turn's own end, never re-announcing that turn", async () => {
  const held = new Set(['limited'])
  let release: (() => void) | undefined
  const failed = (id: string) => {
    const state = turn(id, false)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the feed reads.
    ;(state.latestRequest as { outcome: string }).outcome = 'failure'
    return state
  }
  let latest = failed('limited')
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reads only params here.
    sessions: new Map([['chat', { params: { location } }]]) as never,
    now: () => 10,
    readStatusState: async () => latest,
    readChildWork: () => [],
    switchHolds: {
      held: (_id, requestId) => held.has(requestId),
      parkEnd: (_id, _requestId, announce) => void (release = announce)
    }
  })
  const seen: string[] = []
  let read: ((id: string) => Promise<StructuredAgentSessionStatusState | null>) | undefined
  feed.subscribe({
    id: 'all',
    emit: (event: AgentSessionTurnCompletionEvent) => {
      if (event.type === 'completion') {
        seen.push(`${event.completion.turnId}:${event.completion.outcome}`)
      }
    },
    readsState: (reader) => void (read = reader)
  })
  let sequence = 0
  const observe = (state: StructuredAgentSessionStatusState) =>
    feed.observeProjection('chat', { epoch: 'e', sequence: (sequence += 1), state })

  observe(turn('limited', true))
  observe(latest)
  expect(seen).toEqual([])
  // A question's taker reads as still at work while its end is held.
  expect((await read!('chat'))?.owesWork).toBe(true)
  // A message the hold missed runs and ends before the hold settles.
  observe(turn('next', true))
  observe(turn('next', false))
  expect(seen).toEqual(['next:success'])
  held.clear()
  release!()
  observe(turn('next', false))
  expect(seen).toEqual(['next:success', 'limited:failure'])
  latest = failed('limited')
  expect((await read!('chat'))?.owesWork).toBe(false)
})
