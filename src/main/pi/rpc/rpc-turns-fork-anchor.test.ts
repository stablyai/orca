import { describe, expect, it, vi } from 'vitest'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { PI_RPC_AGENT } from '../rpc-agent-definition'
import { PiRpcTurns } from './rpc-turns'
import { PiRpcSessionAdapter } from './rpc-session-adapter'

function makeHarness(resolveTurnLeaf?: (sessionFile: string) => Promise<string | null>) {
  const events: ProviderTimelineEvent[] = []
  const lane = {
    apply: (batch: readonly ProviderTimelineEvent[]) => {
      events.push(...batch)
    }
  } as unknown as JsonlRpcTimelineLane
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
  return { turns, events, idle, turnEnded, failed, diagnostic }
}

describe('Pi checkpoint fork capability, turn leaf anchor, and adapter wiring', () => {
  it('declares checkpoint fork capability and exposes copyConversation on PiRpcSessionAdapter', () => {
    expect(PI_RPC_AGENT.capabilities.fork).toBe('checkpoint')
    const adapter = new PiRpcSessionAdapter({
      resolveLaunch: async () => {
        throw new Error('unused')
      },
      onLifecycle: () => {},
      onSettled: () => {},
      logger: { warn: () => {}, error: () => {} }
    })
    expect(typeof adapter.copyConversation).toBe('function')
  })

  it('captures Pi leafId as providerTurnId when a live turn settles idle', async () => {
    const resolveTurnLeaf = vi.fn(async (file: string) => {
      expect(file).toBe('/tmp/pi/session.jsonl')
      return 'pi-leaf-abc123'
    })
    const { turns, events, idle, turnEnded } = makeHarness(resolveTurnLeaf)

    turns.receive({ type: 'agent_start' })
    turns.receive({ type: 'agent_settled' })

    await vi.waitFor(() => {
      expect(turnEnded).toHaveBeenCalledTimes(1)
    })
    expect(idle).toHaveBeenCalledTimes(1)
    const endEvent = events.find((event) => event.type === 'turn.end')
    expect(endEvent).toMatchObject({
      type: 'turn.end',
      state: 'completed',
      outcome: 'success',
      providerTurnId: 'pi-leaf-abc123'
    })
  })

  it('still completes the turn without blocking if resolveTurnLeaf rejects', async () => {
    const resolveTurnLeaf = vi.fn(async () => {
      throw new Error('rpc timeout')
    })
    const { turns, events, turnEnded, diagnostic, failed } = makeHarness(resolveTurnLeaf)

    turns.receive({ type: 'agent_start' })
    turns.receive({ type: 'agent_settled' })

    await vi.waitFor(() => {
      expect(turnEnded).toHaveBeenCalledTimes(1)
    })
    expect(failed).not.toHaveBeenCalled()
    expect(diagnostic).toHaveBeenCalledTimes(1)
    const endEvent = events.find((event) => event.type === 'turn.end')
    expect(endEvent).toMatchObject({ type: 'turn.end', state: 'completed', outcome: 'success' })
    expect(
      endEvent && 'providerTurnId' in endEvent ? endEvent.providerTurnId : undefined
    ).toBeUndefined()
  })

  it('aborts settlement if new activity arrives while resolveTurnLeaf is in flight', async () => {
    const deferred = Promise.withResolvers<string | null>()
    const { turns, events, turnEnded } = makeHarness(() => deferred.promise)

    turns.receive({ type: 'agent_start' })
    turns.receive({ type: 'agent_settled' })

    await vi.waitFor(() => {
      expect(turns.working).toBe(true)
    })
    // User starts new activity before leaf lookup finishes.
    turns.receive({ type: 'agent_start' })
    deferred.resolve('stale-leaf-id')
    await Promise.resolve()
    await Promise.resolve()

    expect(turnEnded).not.toHaveBeenCalled()
    expect(events.some((event) => event.type === 'turn.end')).toBe(false)
  })
})
