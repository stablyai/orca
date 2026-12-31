import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from './fake-provider-relay-channel.test-fixture'
import { RelayedProviderChild } from './relayed-provider-child'
import { relayedManagedProcess } from './relayed-managed-process'

const policy = () => ({ idleStopMs: null, markers: [] })

/** An agent whose daemon answers each close from `replies` in turn; its clock is fake. */
async function agentClosedWith(replies: unknown[]) {
  vi.useFakeTimers()
  const relay = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
  const daemon = { daemonInstance: 'daemon-1' }
  const channel = Object.assign(relay.channel, daemon, {
    close: async () => {
      const reply = replies.shift()
      if (reply instanceof Error) {
        throw reply
      }
      return reply
    }
  })
  const child = new RelayedProviderChild({ channel, relayId: 'r', pid: 42, policy })
  await child.start(0)
  const managed = relayedManagedProcess(child)
  const closeAfterGrace = async () => {
    const closing = managed.close()
    await vi.advanceTimersByTimeAsync(15_000)
    return closing
  }
  return { relay, channel, managed, closeAfterGrace }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('relayed managed process', () => {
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

  it.each([
    ['closed:false', { closed: false }],
    ['a reply without a verdict', {}],
    ['a timeout', new Error('Request timed out')],
    ['a transport error', new Error('Connection lost')]
  ])('stays live after %s', async (_name, reply) => {
    const { managed, closeAfterGrace } = await agentClosedWith([reply])

    await expect(closeAfterGrace()).resolves.toEqual({ root: 'live', tree: null })
    expect(managed.rootVerdict).toBe('live')
    expect(managed.exitStatus).toBeNull()
  })
})
