import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeRpcSubscriptionHandlers } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import {
  acquireHostStructuredAgentAvailability,
  firstHostStructuredAgentAvailability,
  readHostStructuredAgentAvailability,
  subscribeHostStructuredAgentAvailability
} from './host-structured-agent-availability'

const { subscribeRuntimeRpcMock } = vi.hoisted(() => ({
  subscribeRuntimeRpcMock:
    vi.fn<
      (
        target: RuntimeClientTarget,
        method: string,
        params: unknown,
        handlers: RuntimeRpcSubscriptionHandlers
      ) => Promise<{ unsubscribe: () => void }>
    >()
}))

vi.mock('../../rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: (...args: Parameters<typeof subscribeRuntimeRpcMock>) =>
    subscribeRuntimeRpcMock(...args)
}))

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

describe('host-structured-agent-availability', () => {
  const cleanups: (() => void)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
    await flushMicrotasks()
    subscribeRuntimeRpcMock.mockReset()
  })

  it('settles initial pending availability on port loss, fills in on renewal, and retains received snapshots', async () => {
    let handlers: RuntimeRpcSubscriptionHandlers | undefined
    const unsubscribe = vi.fn()
    subscribeRuntimeRpcMock.mockImplementationOnce(async (_target, _method, _params, next) => {
      handlers = next
      return { unsubscribe }
    })

    const owner = {
      target: { kind: 'local' as const },
      executionHostId: 'local:test-onlost',
      runtimeId: null,
      pairingRevision: undefined
    }
    const notifications: string[] = []
    cleanups.push(
      subscribeHostStructuredAgentAvailability(() => {
        notifications.push(
          readHostStructuredAgentAvailability(
            owner.executionHostId,
            owner.runtimeId,
            owner.pairingRevision
          ).state
        )
      })
    )
    cleanups.push(acquireHostStructuredAgentAvailability(owner))

    let firstSettled = false
    void firstHostStructuredAgentAvailability(owner).then(() => {
      firstSettled = true
    })
    await flushMicrotasks()

    expect(
      readHostStructuredAgentAvailability(
        owner.executionHostId,
        owner.runtimeId,
        owner.pairingRevision
      )
    ).toEqual({ state: 'pending' })
    expect(firstSettled).toBe(false)

    // Pre-first-answer port loss must settle pending -> unavailable and resolve first without unsubscribing.
    handlers?.onLost?.()
    await flushMicrotasks()

    expect(firstSettled).toBe(true)
    expect(
      readHostStructuredAgentAvailability(
        owner.executionHostId,
        owner.runtimeId,
        owner.pairingRevision
      )
    ).toEqual({ state: 'unavailable' })
    expect(notifications).toEqual(['unavailable'])
    expect(unsubscribe).not.toHaveBeenCalled()

    // Renewed stream delivers the first answer and fills in the menu state.
    handlers?.onEvent({
      type: 'availability',
      agents: [{ agent: 'claude', state: 'available', chatProgram: 'available' }]
    })
    const received = readHostStructuredAgentAvailability(
      owner.executionHostId,
      owner.runtimeId,
      owner.pairingRevision
    )
    expect(received.state).toBe('received')
    if (received.state === 'received') {
      expect(received.byAgent.get('claude')).toEqual({
        agent: 'claude',
        state: 'available',
        chatProgram: 'available'
      })
    }
    expect(notifications).toEqual(['unavailable', 'received'])

    // A later port loss keeps the received snapshot and does not regress to unavailable.
    handlers?.onLost?.()
    expect(
      readHostStructuredAgentAvailability(
        owner.executionHostId,
        owner.runtimeId,
        owner.pairingRevision
      )
    ).toBe(received)
    expect(notifications).toEqual(['unavailable', 'received'])
    expect(unsubscribe).not.toHaveBeenCalled()
  })
})
