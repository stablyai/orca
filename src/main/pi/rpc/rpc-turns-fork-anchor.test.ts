import { describe, expect, it, vi } from 'vitest'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import type { StructuredAgentSessionTransition } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'
import { PiRpcTurns } from './rpc-turns'

function makeHarness(resolveTurnLeaf?: (sessionFile: string) => Promise<string | null>) {
  const transitions: StructuredAgentSessionTransition[] = []
  const lane = new JsonlRpcTimelineLane({
    sink: {
      tryAppendTransition: (transition) => {
        transitions.push(transition)
        return { accepted: true }
      }
    },
    sessionId: 'sess-pi-1',
    agent: 'pi',
    generation: 'g1',
    namespace: 'sess-pi-1',
    pauseReading: () => {},
    resumeReading: () => {},
    onInputAccepted: () => {},
    onFailed: () => {}
  })
  const idle = vi.fn()
  const turnEnded = vi.fn()
  const failed = vi.fn()
  const diagnostic = vi.fn()
  const turns = new PiRpcTurns({
    lane,
    generation: 'g1',
    send: async () => {},
    request: async (command) => {
      if (command === 'get_state') {
        return {
          sessionFile: '/tmp/pi/session.jsonl',
          isStreaming: false,
          isCompacting: false,
          pendingMessageCount: 0
        }
      }
      return {}
    },
    settled: () => {},
    idle,
    turnEnded,
    failed,
    diagnostic,
    ...(resolveTurnLeaf ? { resolveTurnLeaf } : {})
  })
  return { turns, transitions, idle, turnEnded, failed, diagnostic }
}

function findTurnEndTransition(transitions: readonly StructuredAgentSessionTransition[]) {
  for (const transition of transitions) {
    for (const step of transition.steps) {
      if (
        step.kind === 'settlement' &&
        step.resolution.kind === 'timeline-settlement' &&
        step.resolution.ending
      ) {
        return step.resolution.ending.end
      }
    }
  }
  return undefined
}

/** Drain every microtask the in-flight lookup and settlement chain queued. */
async function flushPendingMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('Pi turn leaf anchor settlement invariants', () => {
  it('captures Pi leafId as providerTurnId when a live turn settles idle', async () => {
    const resolveTurnLeaf = vi.fn(async (file: string) => {
      expect(file).toBe('/tmp/pi/session.jsonl')
      return 'pi-leaf-abc123'
    })
    const { turns, transitions, idle, turnEnded } = makeHarness(resolveTurnLeaf)

    turns.receive({ type: 'agent_start' })
    turns.receive({ type: 'agent_settled' })

    await vi.waitFor(() => {
      expect(turnEnded).toHaveBeenCalledTimes(1)
    })
    expect(idle).toHaveBeenCalledTimes(1)
    expect(findTurnEndTransition(transitions)).toMatchObject({
      state: 'completed',
      outcome: 'success',
      providerTurnId: 'pi-leaf-abc123'
    })
  })

  it('still completes the turn without blocking if resolveTurnLeaf rejects', async () => {
    const resolveTurnLeaf = vi.fn(async () => {
      throw new Error('rpc timeout')
    })
    const { turns, transitions, turnEnded, diagnostic, failed } = makeHarness(resolveTurnLeaf)

    turns.receive({ type: 'agent_start' })
    turns.receive({ type: 'agent_settled' })

    await vi.waitFor(() => {
      expect(turnEnded).toHaveBeenCalledTimes(1)
    })
    expect(failed).not.toHaveBeenCalled()
    expect(diagnostic).toHaveBeenCalledTimes(1)
    const end = findTurnEndTransition(transitions)
    expect(end).toMatchObject({ state: 'completed', outcome: 'success' })
    expect(end && 'providerTurnId' in end ? end.providerTurnId : undefined).toBeUndefined()
  })

  it('aborts settlement if new activity arrives while resolveTurnLeaf is in flight', async () => {
    const deferred = Promise.withResolvers<string | null>()
    const resolveTurnLeaf = vi.fn(() => deferred.promise)
    const { turns, transitions, turnEnded } = makeHarness(resolveTurnLeaf)

    turns.receive({ type: 'agent_start' })
    turns.receive({ type: 'agent_settled' })

    await vi.waitFor(() => {
      expect(resolveTurnLeaf).toHaveBeenCalledTimes(1)
    })
    // User starts new activity while leaf lookup is still in flight.
    turns.receive({ type: 'agent_start' })
    deferred.resolve('stale-leaf-id')
    await flushPendingMicrotasks()

    expect(turnEnded).not.toHaveBeenCalled()
    expect(findTurnEndTransition(transitions)).toBeUndefined()
  })

  it('settles the same in-flight lookup when no new activity arrives', async () => {
    const deferred = Promise.withResolvers<string | null>()
    const resolveTurnLeaf = vi.fn(() => deferred.promise)
    const { turns, transitions, turnEnded } = makeHarness(resolveTurnLeaf)

    turns.receive({ type: 'agent_start' })
    turns.receive({ type: 'agent_settled' })

    await vi.waitFor(() => {
      expect(resolveTurnLeaf).toHaveBeenCalledTimes(1)
    })
    deferred.resolve('live-leaf-id')
    await flushPendingMicrotasks()

    expect(turnEnded).toHaveBeenCalledTimes(1)
    expect(findTurnEndTransition(transitions)).toMatchObject({
      state: 'completed',
      providerTurnId: 'live-leaf-id'
    })
  })
})
