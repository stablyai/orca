import { describe, expect, it, vi } from 'vitest'
import { RelayAuthCoordinator } from './relay-auth-coordinator'
import type { RelayAuthContext } from './relay-auth-identity'
import type { RelayUnavailableReason } from './relay-readiness'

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
  function reconnectingBroker() {
    const waiters: (() => void)[] = []
    const noFailure = (): RelayUnavailableReason | null => null
    const broker = {
      waiters,
      live: true,
      recovering: false,
      controlFailure: noFailure(),
      closeNow: () => {},
      isLive: () => broker.live,
      isRecovering: () => broker.recovering,
      recoveryAttemptSettled: () => new Promise<void>((resolve) => waiters.push(resolve)),
      drop(code: number) {
        broker.live = false
        broker.recovering = true
        broker.controlFailure = `control_closed_${code}`
      },
      settleAttempt: (recovered: boolean) => {
        if (recovered) {
          broker.live = true
          broker.recovering = false
          broker.controlFailure = null
        }
        waiters.at(-1)?.()
      }
    }
    return broker
  }

  async function registeredWith(broker: ReturnType<typeof reconnectingBroker>) {
    const coordinator = new RelayAuthCoordinator({
      readContext: async () => SIGNED_IN,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the coordinator reads only the broker members this fake implements.
      openBroker: async () => broker as never,
      onStatus: () => {}
    })
    coordinator.reconcile()
    expect(await coordinator.waitForReadiness(0)).toMatchObject({ ready: true })
    return coordinator
  }

  it('waits for the control to come back instead of failing at once', async () => {
    const broker = reconnectingBroker()
    const coordinator = await registeredWith(broker)
    broker.drop(1006)

    const readiness = coordinator.waitForReadiness(5_000)
    // The first attempt fails; the wait keeps going through the scheduled retry.
    await vi.waitFor(() => expect(broker.waiters).toHaveLength(1))
    broker.settleAttempt(false)
    await vi.waitFor(() => expect(broker.waiters).toHaveLength(2))
    broker.settleAttempt(true)

    expect(await readiness).toMatchObject({ ready: true, broker })
    coordinator.stop()
  })

  it('reports the last close code when the control does not return in time', async () => {
    const broker = reconnectingBroker()
    const coordinator = await registeredWith(broker)
    broker.drop(4409)

    expect(await coordinator.waitForReadiness(20)).toMatchObject({
      ready: false,
      reason: 'control_closed_4409'
    })
    coordinator.stop()
  })
})
