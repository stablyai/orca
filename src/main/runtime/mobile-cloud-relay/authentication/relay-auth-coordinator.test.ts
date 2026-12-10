import { describe, expect, it, vi } from 'vitest'
import { RelayAuthCoordinator } from './relay-auth-coordinator'
import type { RelayAuthContext } from './relay-auth-identity'
import { ReconnectingRelayBroker } from '../testing/reconnecting-relay-broker.test-fixture'

const SIGNED_IN: RelayAuthContext = {
  identity: { userId: 'user', profileId: 'profile', organizationId: 'org' },
  accessToken: 'token',
  relayEntitled: true
}

describe('RelayAuthCoordinator readiness', () => {
  it('stops reporting a sign-out once a later read finds a signed-in account', async () => {
    let context: RelayAuthContext | null = null
    const coordinator = new RelayAuthCoordinator({
      readContext: async () => context,
      // The first broker connection after sign-in is still in flight at the mint deadline.
      openBroker: () => new Promise(() => {}),
      onStatus: () => {}
    })
    coordinator.reconcile()
    expect(await coordinator.waitForReadiness(0)).toMatchObject({ reason: 'signed_out' })

    context = SIGNED_IN
    coordinator.reconcile()
    expect(await coordinator.waitForReadiness(20)).toMatchObject({
      ready: false,
      reason: 'control_not_active'
    })
    coordinator.stop()
  })

  it('keeps a connection failure reason while the next connect is in flight', async () => {
    let open = (): Promise<never> => Promise.reject(new Error('relay_control_closed_4429'))
    const coordinator = new RelayAuthCoordinator({
      readContext: async () => SIGNED_IN,
      openBroker: () => open(),
      onStatus: () => {}
    })
    coordinator.reconcile()
    expect(await coordinator.waitForReadiness(0)).toMatchObject({ reason: 'rate_limited' })

    open = () => new Promise(() => {})
    coordinator.reconcile()
    expect(await coordinator.waitForReadiness(20)).toMatchObject({ reason: 'rate_limited' })
    coordinator.stop()
  })
})

describe('RelayAuthCoordinator readiness while a control reconnects', () => {
  async function registered(broker: ReconnectingRelayBroker) {
    let opens = 0
    const coordinator = new RelayAuthCoordinator({
      readContext: async () => SIGNED_IN,
      openBroker: async () => {
        opens++
        return broker
      },
      onStatus: () => {}
    })
    coordinator.reconcile()
    expect(await coordinator.waitForReadiness(0)).toMatchObject({ ready: true })
    return { coordinator, opens: () => opens }
  }

  it('keeps a reconnecting broker on reconcile and waits for its control to return', async () => {
    const broker = new ReconnectingRelayBroker()
    const { coordinator, opens } = await registered(broker)
    broker.drop(1006)

    coordinator.reconcile()
    const readiness = coordinator.waitForReadiness(5_000)
    // The first attempt fails; the wait carries on into the next one.
    await vi.waitFor(() => expect(broker.attemptWaiters.size).toBe(1))
    broker.endAttempt(false)
    await vi.waitFor(() => expect(broker.attemptWaiters.size).toBe(1))
    broker.endAttempt(true)

    expect(await readiness).toMatchObject({ ready: true, broker })
    expect(opens()).toBe(1)
    coordinator.stop()
  })

  it('reports the close code at the deadline and drops the timed-out waiter', async () => {
    const broker = new ReconnectingRelayBroker()
    const { coordinator } = await registered(broker)
    broker.drop(4409)

    expect(await coordinator.waitForReadiness(20)).toMatchObject({
      ready: false,
      reason: 'control_closed_4409'
    })
    expect(broker.attemptWaiters.size).toBe(0)
    coordinator.stop()
  })

  it('fails at once when the next attempt starts after the deadline', async () => {
    const broker = new ReconnectingRelayBroker()
    const { coordinator } = await registered(broker)
    broker.drop(4409, Number.MAX_SAFE_INTEGER)

    expect(await coordinator.waitForReadiness(20_000)).toMatchObject({
      ready: false,
      reason: 'control_closed_4409'
    })
    expect(broker.attemptWaiters.size).toBe(0)
    coordinator.stop()
  })
})
