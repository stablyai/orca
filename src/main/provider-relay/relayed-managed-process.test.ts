import { describe, expect, it } from 'vitest'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from './fake-provider-relay-channel.test-fixture'
import { RelayedProviderChild } from './relayed-provider-child'
import { relayedManagedProcess } from './relayed-managed-process'

const policy = () => ({ idleStopMs: null, markers: [] })

async function attachedAgent(reattach?: () => Promise<unknown>) {
  let closes = 0
  const relay = fakeProviderRelayChannel({
    attach: async () => EMPTY_RELAY_ATTACH,
    ...(reattach ? { reattach } : {})
  })
  const channel = Object.assign(relay.channel, {
    close: async () => {
      closes++
      throw new Error('Disconnected')
    }
  })
  const child = new RelayedProviderChild({ channel, relayId: 'r', pid: 42, policy })
  await child.start(0)
  return { relay, managed: relayedManagedProcess(child), closes: () => closes }
}

describe('relayed managed process', () => {
  // Restart daemon disconnects the relay client on purpose, so the child never reattaches; the
  // restart then stops the daemon, and no relayExit can ever arrive.
  it('an agent whose daemon the restart stopped after an explicit disconnect counts as exited', async () => {
    const { relay, managed, closes } = await attachedAgent()

    relay.sink().disconnected(true)
    relay.sink().hostStopped()

    await expect(managed.close()).resolves.toEqual({ root: 'exited', tree: 'exited' })
    expect(managed.rootVerdict).toBe('exited')
    expect(managed.exitStatus).toMatchObject({ outcomeLost: true })
    expect(closes()).toBe(0)
  })

  it('an agent whose reattach an explicit disconnect superseded ends once its daemon is stopped', async () => {
    const reattaching = Promise.withResolvers<null>()
    const { relay, managed, closes } = await attachedAgent(() => reattaching.promise)

    relay.sink().disconnected(false)
    relay.sink().disconnected(true)
    reattaching.resolve(null)
    relay.sink().hostStopped()

    await expect(managed.close()).resolves.toEqual({ root: 'exited', tree: 'exited' })
    expect(managed.exitStatus).toMatchObject({ outcomeLost: true })
    expect(closes()).toBe(0)
  })

  it('carries daemon stop reasons onto exitStatus and omits them for ordinary exits', async () => {
    for (const [exit, expected] of [
      [
        { code: 0, signal: null, error: 'line-too-large' as const, closed: true as const },
        'line-too-large'
      ],
      [
        { code: 0, signal: null, idleStopped: true as const, closed: true as const },
        'idle-stopped'
      ],
      [{ code: 0, signal: null, capStopped: true as const, closed: true as const }, 'cap-stopped'],
      [
        { code: 0, signal: null, capStopped: true as const, idleStopped: true as const },
        'cap-stopped'
      ],
      [{ code: 0, signal: null, closed: true as const }, 'closed'],
      [{ code: 0, signal: null }, undefined]
    ] as const) {
      const { relay, managed } = await attachedAgent()
      relay.sink().exit(exit)
      await managed.exitPromise
      expect(managed.exitStatus?.relayStop).toBe(expected)
    }

    const { relay, managed } = await attachedAgent()
    relay.sink().exit({ code: null, signal: null, ownerLost: true })
    await managed.exitPromise
    expect(managed.exitStatus).toMatchObject({ ownerLost: true })
    expect(managed.exitStatus?.outcomeLost).toBeUndefined()
    expect(managed.rootExitObserved).toBe(false)
  })

  it('reports tree unverifiable when relayClose returns closed:false and retries until proven', async () => {
    const replies = [{ closed: false }, { closed: true }]
    let closeCalls = 0
    const relay = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
    const channel = Object.assign(relay.channel, {
      close: async () => {
        closeCalls++
        if (closeCalls === 1) {
          relay.sink().exit({ code: 0, signal: null })
        }
        return replies[closeCalls - 1] ?? { closed: true }
      }
    })
    const child = new RelayedProviderChild({ channel, relayId: 'r-tree', pid: 42, policy })
    await child.start(0)
    const managed = relayedManagedProcess(child)

    await expect(managed.close()).resolves.toEqual({ root: 'exited', tree: 'unverifiable' })
    expect(closeCalls).toBe(1)

    await expect(managed.close()).resolves.toEqual({ root: 'exited', tree: 'exited' })
    expect(closeCalls).toBe(2)
  })

  it('does not leave tree unverifiable when a failed close is followed by a lost daemon', async () => {
    let closeCalls = 0
    const relay = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
    const closeReturned = Promise.withResolvers<void>()
    const channel = Object.assign(relay.channel, {
      close: async () => {
        closeCalls++
        queueMicrotask(() => closeReturned.resolve())
        return { closed: false }
      }
    })
    const child = new RelayedProviderChild({ channel, relayId: 'r-lost', pid: 43, policy })
    await child.start(0)
    const managed = relayedManagedProcess(child)

    const pending = managed.close()
    await closeReturned.promise
    await Promise.resolve()
    expect(closeCalls).toBe(1)
    expect(child.closeState().isCloseUnproven).toBe(true)

    relay.sink().hostStopped()
    await expect(pending).resolves.toEqual({ root: 'exited', tree: 'exited' })
    await expect(managed.close()).resolves.toEqual({ root: 'exited', tree: 'exited' })
    expect(closeCalls).toBe(1)
  })
})
