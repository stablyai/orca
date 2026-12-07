import { expect, it } from 'vitest'
import type { AgentSessionTurnCompletionEvent } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentChildWorkLivenessCandidate } from '../../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import { StructuredAgentSessionTurnCompletionFeed } from './structured-agent-session-turn-completion-feed'

// S1a: R's row completes, and before the feed observes its end a send S is admitted (owesWork
// holds R's end back). When the pause then refuses S, S never ran: R's end is still told, first.
const PAUSE = { kind: 'selectionUnavailableAfterSignInChange' }
const GENERIC = { kind: 'notSignedIn' }

function state(
  request: { kind: 'turn' | 'refused-send'; id: string; running?: boolean },
  extra: { owesWork?: boolean; failure?: { kind: string } } = {}
): StructuredAgentSessionStatusState {
  const running = request.running === true
  const value = {
    latestRequest: {
      kind: request.kind,
      id: request.id,
      turnState: request.kind === 'turn' ? (running ? 'running' : 'completed') : null,
      outcome: running ? null : request.kind === 'turn' ? 'success' : 'failure',
      settledAt: running ? undefined : 1
    },
    owesWork: extra.owesWork === true,
    ...(extra.failure ? { turnFailure: extra.failure } : {}),
    pendingPromptIds: [],
    summary: { status: running || extra.owesWork ? 'working' : 'idle' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the feed reads.
  return value as unknown as StructuredAgentSessionStatusState
}

function feedOf(workers: () => readonly AgentChildWorkLivenessCandidate[] = () => []) {
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reads only params here.
    sessions: new Map([['chat', { params: { location: { kind: 'local' } } }]]) as never,
    now: () => 10,
    readStatusState: async () => null,
    readChildWork: workers
  })
  const ends: [string, string][] = []
  // The ends told just before a paused send, naming it: the connector keeps its delivery for its own.
  const before: [string, string][] = []
  feed.subscribe({
    id: 'connectors',
    includePrompts: true,
    includeHeld: true,
    emit: (event: AgentSessionTurnCompletionEvent) => {
      if (event.type === 'completion') {
        ends.push([event.completion.turnId, event.completion.outcome])
        if (event.completion.beforePausedSend) {
          before.push([event.completion.turnId, event.completion.beforePausedSend])
        }
      }
    }
  })
  let sequence = 0
  const observe = (value: StructuredAgentSessionStatusState) =>
    feed.observeProjection('chat', { epoch: 'e', sequence: (sequence += 1), state: value })
  return { ends, before, observe }
}

it('tells R’s end before a pending send the pause then refuses, never losing it', () => {
  const { ends, before, observe } = feedOf()
  observe(state({ kind: 'turn', id: 'r', running: true }))
  observe(state({ kind: 'turn', id: 'r', running: true }))
  // R's row completed, its end not yet observed, and S admitted: S owes work.
  observe(state({ kind: 'turn', id: 'r' }, { owesWork: true }))
  expect(ends).toEqual([])
  // The pause refuses S before it reached the agent.
  observe(state({ kind: 'refused-send', id: 's' }, { failure: PAUSE }))
  expect(ends).toEqual([
    ['r', 'success'],
    ['s', 'failure']
  ])
  expect(before).toEqual([['r', 's']])
})

it('leaves a true standalone pause as it was: R told once at its own end', () => {
  const { ends, observe } = feedOf()
  observe(state({ kind: 'turn', id: 'r', running: true }))
  observe(state({ kind: 'turn', id: 'r', running: true }))
  observe(state({ kind: 'turn', id: 'r' }))
  observe(state({ kind: 'turn', id: 'r' }, { owesWork: true }))
  observe(state({ kind: 'refused-send', id: 's' }, { failure: PAUSE }))
  expect(ends).toEqual([
    ['r', 'success'],
    ['s', 'failure']
  ])
})

it('leaves any other refusal, and a send that runs, as they were', () => {
  const generic = feedOf()
  generic.observe(state({ kind: 'turn', id: 'r', running: true }))
  generic.observe(state({ kind: 'turn', id: 'r', running: true }))
  generic.observe(state({ kind: 'turn', id: 'r' }, { owesWork: true }))
  generic.observe(state({ kind: 'refused-send', id: 's' }, { failure: GENERIC }))
  expect(generic.ends).toEqual([['s', 'failure']])

  const ran = feedOf()
  ran.observe(state({ kind: 'turn', id: 'r', running: true }))
  ran.observe(state({ kind: 'turn', id: 'r', running: true }))
  ran.observe(state({ kind: 'turn', id: 'r' }, { owesWork: true }))
  ran.observe(state({ kind: 'turn', id: 's', running: true }))
  // A later pause no longer brings back an end the run already superseded.
  ran.observe(state({ kind: 'refused-send', id: 'p' }, { failure: PAUSE }))
  expect(ran.ends).toEqual([['p', 'failure']])
})

// R ended while its workers ran, so those who hear held ends heard it then. The workers finish,
// and before any other commit S is admitted (owesWork) and the pause refuses it: R's end is told to
// everyone else, and not again to those who heard it held.
it('tells a held end that a pause brings back only to those who did not hear it held', () => {
  let workers: readonly AgentChildWorkLivenessCandidate[] = []
  const { ends, observe } = feedOf(() => workers)
  observe(state({ kind: 'turn', id: 'r', running: true }))
  observe(state({ kind: 'turn', id: 'r', running: true }))
  workers = [{ kind: 'agent', state: 'working' }]
  observe(state({ kind: 'turn', id: 'r' }))
  expect(ends).toEqual([['r', 'success']])
  workers = []
  observe(state({ kind: 'turn', id: 'r' }, { owesWork: true }))
  observe(state({ kind: 'refused-send', id: 's' }, { failure: PAUSE }))
  expect(ends).toEqual([
    ['r', 'success'],
    ['s', 'failure']
  ])
})
