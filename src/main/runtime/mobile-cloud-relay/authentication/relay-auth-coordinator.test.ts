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

describe('RelayAuthCoordinator overlapping work', () => {
  it('renews through a reconcile that keeps the broker and refuses after a fence or account switch', async () => {
    let context = SIGNED_IN
    let finishRead = (): void => {}
    let renew = (_rejected?: string): Promise<RelayAccessTokenRefresh> =>
      Promise.reject(new Error('not opened'))
    let rejectedToken: string | undefined
    const coordinator = new RelayAuthCoordinator({
      readContext: async (rejected) => {
        rejectedToken = rejected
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
      const renewal = renew('refused')
      // Dropped here, a slow clock keeps presenting an expired token.
      expect(rejectedToken).toBe('refused')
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

  it('goes on with the new team when a retry finds it changed, and stops for another account', async () => {
    vi.useFakeTimers()
    let identity = SIGNED_IN.identity
    const opened: string[] = []
    const coordinator = new RelayAuthCoordinator({
      readContext: async () => ({ ...SIGNED_IN, identity }),
      openBroker: async ({ context }) => {
        opened.push(`${context.identity.userId}/${context.identity.organizationId}`)
        throw new Error('relay_control_closed_1006')
      },
      onStatus: () => {},
      random: () => 0.5
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      coordinator.reconcile()
      await vi.advanceTimersByTimeAsync(0)
      identity = { ...identity, organizationId: 'org-2' }
      await vi.advanceTimersByTimeAsync(60_000)
      expect(opened.slice(0, 2)).toEqual(['user/org', 'user/org-2'])
      const before = opened.length
      identity = { ...identity, userId: 'bob' }
      await vi.advanceTimersByTimeAsync(120_000)
      expect(opened).toHaveLength(before)
    } finally {
      coordinator.stop()
      vi.useRealTimers()
    }
  })
})
