import { describe, expect, it } from 'vitest'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from './fake-provider-relay-channel.test-fixture'
import { RelayedProviderChild } from './relayed-provider-child'
import { relayedManagedProcess } from './relayed-managed-process'

const policy = () => ({ idleStopMs: null, markers: [] })

describe('relayed close proof', () => {
  // A close the daemon proves removes the relay (host.close removes only after root+tree exit is
  // proven and exit delivery drained), so the app need not wait out the 15s socket race for a
  // relayExit that a lost attach (STA-19116 drop, superseded stream) can withhold.
  it('a close the daemon proves counts as exited even when no relayExit arrives', async () => {
    const relay = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
    const channel = Object.assign(relay.channel, {
      close: async () => ({ closed: true })
    })
    const child = new RelayedProviderChild({ channel, relayId: 'r-proven', pid: 44, policy })
    await child.start(0)
    const managed = relayedManagedProcess(child)

    await expect(managed.close()).resolves.toEqual({ root: 'exited', tree: 'exited' })
    expect(managed.rootVerdict).toBe('exited')
    expect(managed.exitStatus).toMatchObject({ outcomeLost: true })
    expect(child.closeState().isRemoved).toBe(true)
  })

  it('a close the daemon confirms after the 15s wait is proven without a further close', async () => {
    const relay = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
    const channel = Object.assign(relay.channel, {
      close: async () => ({ closed: true })
    })
    const child = new RelayedProviderChild({ channel, relayId: 'r-late', pid: 45, policy })
    await child.start(0)
    const managed = relayedManagedProcess(child)

    // The socket race is lost (no relayExit in time), but the daemon answered closed:true.
    await expect(managed.close()).resolves.toEqual({ root: 'exited', tree: 'exited' })
    await expect(managed.close()).resolves.toEqual({ root: 'exited', tree: 'exited' })
    expect(managed.exitStatus).toMatchObject({ outcomeLost: true })
  })
})
