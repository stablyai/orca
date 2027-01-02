import { expect, it, vi } from 'vitest'
import type { RuntimeRpcSubscriptionHandlers } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import * as availability from './host-structured-agent-availability'

const subscribe = vi.hoisted(() => vi.fn())
vi.mock('../../rpc/subscriptions/runtime-rpc-subscribe', () => ({ subscribeRuntimeRpc: subscribe }))

it('ends the first wait when the backend port is lost, then takes the renewed answer', async () => {
  const unsubscribe = vi.fn()
  subscribe.mockResolvedValue({ unsubscribe })
  const owner = {
    target: { kind: 'local' as const },
    executionHostId: 'local',
    runtimeId: null,
    pairingRevision: undefined
  }
  const read = () => availability.readHostStructuredAgentAvailability('local', null, undefined)
  const listener = vi.fn()
  const stopListening = availability.subscribeHostStructuredAgentAvailability(listener)
  const release = availability.acquireHostStructuredAgentAvailability(owner)
  const handlers: RuntimeRpcSubscriptionHandlers = subscribe.mock.calls[0]![3]
  expect(read()).toEqual({ state: 'pending' })

  handlers.onLost?.()
  expect(read()).toEqual({ state: 'unavailable' })
  expect(listener).toHaveBeenCalledTimes(1)
  await availability.firstHostStructuredAgentAvailability(owner)
  expect(unsubscribe).not.toHaveBeenCalled()

  handlers.onEvent({ type: 'availability', agents: [{ agent: 'codex', state: 'available' }] })
  const received = read()
  expect(received.state === 'received' && received.byAgent.has('codex')).toBe(true)
  expect(listener).toHaveBeenCalledTimes(2)
  handlers.onLost?.()
  expect(read()).toBe(received)
  expect(listener).toHaveBeenCalledTimes(2)
  stopListening()
  release()
})
