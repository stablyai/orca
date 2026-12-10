import { describe, expect, it } from 'vitest'
import { RelayAuthCoordinator } from './relay-auth-coordinator'
import type { RelayAuthContext } from './relay-auth-identity'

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
