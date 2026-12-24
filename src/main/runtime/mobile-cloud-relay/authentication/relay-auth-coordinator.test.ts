import { describe, expect, it, vi } from 'vitest'
import type { RelayAccessTokenRefresh } from '../session-lifecycle/relay-session-broker-contract'
import { publishSystemResume, publishSystemSuspend } from '../../../power/system-power-lifecycle'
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
    let context: RelayAuthContext | null = SIGNED_IN
    const coordinator = new RelayAuthCoordinator({
      readContext: async () => {
        if (!context) {
          // A real account read takes a turn of the event loop, not just a microtask.
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
        return context
      },
      openBroker: async () => {
        opens++
        return broker
      },
      onStatus: () => {}
    })
    coordinator.reconcile()
    expect(await coordinator.waitForReadiness(0)).toMatchObject({ ready: true })
    return {
      coordinator,
      opens: () => opens,
      signOut: () => {
        context = null
      }
    }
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

  it('pulls a backed-off attempt forward instead of failing until it fires', async () => {
    const broker = new ReconnectingRelayBroker()
    const { coordinator } = await registered(broker)
    broker.drop(1006, { at: Number.MAX_SAFE_INTEGER })

    const readiness = coordinator.waitForReadiness(5_000)
    await vi.waitFor(() => expect(broker.attemptWaiters.size).toBe(1))
    expect(broker.expedited).toBe(1)
    broker.endAttempt(true)

    expect(await readiness).toMatchObject({ ready: true, broker })
    coordinator.stop()
  })

  it('fails at once with the close code when a Retry-After forbids an earlier attempt', async () => {
    const broker = new ReconnectingRelayBroker()
    const { coordinator } = await registered(broker)
    broker.drop(4409, { at: Number.MAX_SAFE_INTEGER, retryAfter: true })

    expect(await coordinator.waitForReadiness(20_000)).toMatchObject({
      ready: false,
      reason: 'control_closed_4409'
    })
    expect(broker.expedited).toBe(0)
    expect(broker.attemptWaiters.size).toBe(0)
    coordinator.stop()
  })

  it('settles a sign-out before reporting the old broker close code', async () => {
    const broker = new ReconnectingRelayBroker()
    const { coordinator, signOut } = await registered(broker)
    broker.drop(4409, { at: Number.MAX_SAFE_INTEGER, retryAfter: true })
    signOut()
    coordinator.reconcile()

    expect(await coordinator.waitForReadiness(20_000)).toMatchObject({
      ready: false,
      reason: 'signed_out'
    })
    coordinator.stop()
  })
})

describe('RelayAuthCoordinator overlapping work', () => {
  it('renews through a reconcile that keeps the broker and refuses after a fence or account switch', async () => {
    let context = SIGNED_IN
    let finishRead = (): void => {}
    let renew = (): Promise<RelayAccessTokenRefresh> => Promise.reject(new Error('not opened'))
    const coordinator = new RelayAuthCoordinator({
      readContext: async () => {
        const read = context
        await new Promise<void>((resolve) => (finishRead = resolve))
        return read
      },
      openBroker: async ({ refreshAccessToken }) => {
        renew = refreshAccessToken
        return new ReconnectingRelayBroker()
      },
      onStatus: () => {}
    })
    const register = async (): Promise<void> => {
      coordinator.reconcile()
      finishRead()
      expect(await coordinator.waitForReadiness(0)).toMatchObject({ ready: true })
    }
    const renewDuring = (overlap: () => void): Promise<RelayAccessTokenRefresh> => {
      const renewal = renew()
      const finishRenewalRead = finishRead
      overlap()
      finishRenewalRead()
      return renewal
    }

    await register()
    await expect(renewDuring(() => coordinator.reconcile())).resolves.toEqual({
      accessToken: 'token'
    })
    finishRead()
    await expect(renewDuring(() => coordinator.fenceAndCloseNow())).resolves.toEqual({
      accessToken: null
    })

    await register()
    const staleRenew = renew
    context = {
      ...SIGNED_IN,
      identity: { ...SIGNED_IN.identity, organizationId: 'org-2' },
      accessToken: 'token-2'
    }
    const switched = staleRenew()
    finishRead()
    await expect(switched).resolves.toEqual({ accessToken: null })
    await register()
    await expect(staleRenew()).resolves.toEqual({ accessToken: null })
    coordinator.stop()
  })

  it('releases a control whose demand ended while asleep and still opening', async () => {
    vi.useFakeTimers()
    let demand = true
    let finishOpen = (): void => {}
    const broker = new ReconnectingRelayBroker()
    const statuses: string[] = []
    const coordinator = new RelayAuthCoordinator({
      readContext: async () => SIGNED_IN,
      hasDemand: () => demand,
      openBroker: async () => {
        await new Promise<void>((resolve) => (finishOpen = resolve))
        return broker
      },
      onStatus: (status) => statuses.push(status),
      lingerMs: 1_000
    })
    try {
      coordinator.reconcile()
      await vi.advanceTimersByTimeAsync(0)
      publishSystemSuspend()
      demand = false
      coordinator.reconcile(true)
      publishSystemResume()
      finishOpen()
      await vi.advanceTimersByTimeAsync(0)
      expect(statuses).toEqual(['connecting', 'standby'])

      await vi.advanceTimersByTimeAsync(1_000)
      expect(broker.isLive()).toBe(false)
    } finally {
      coordinator.stop()
      publishSystemResume()
      vi.useRealTimers()
    }
  })
})
