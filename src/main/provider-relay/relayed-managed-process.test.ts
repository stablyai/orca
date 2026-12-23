import { afterEach, describe, expect, it, vi } from 'vitest'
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

const NOT_FOUND = new Error('Relay not found')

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

  it.each([
    ['closed the relay', { closed: true }],
    ['no longer has the relay', NOT_FOUND]
  ])('counts as exited without a relayExit once its daemon %s', async (_name, reply) => {
    const { managed, closeAfterGrace } = await agentClosedWith([reply, NOT_FOUND])

    await expect(closeAfterGrace()).resolves.toEqual({ root: 'exited', tree: 'exited' })
    expect(managed.rootVerdict).toBe('exited')
    await vi.runAllTimersAsync()
    expect(managed.exitStatus).toEqual({
      code: null,
      signal: null,
      processless: false,
      relayStop: 'closed'
    })
    await expect(managed.close()).resolves.toEqual({ root: 'exited', tree: 'exited' })
  })

  it('a retry counts as exited when the relay an unproven close left is gone', async () => {
    const { closeAfterGrace } = await agentClosedWith([{ closed: false }, NOT_FOUND])

    await expect(closeAfterGrace()).resolves.toEqual({ root: 'live', tree: null })
    await expect(closeAfterGrace()).resolves.toEqual({ root: 'exited', tree: 'exited' })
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

  it.each([['daemon-2'], [null]])(
    'stays live when the daemon missing the relay is %s, not the one it was attached on',
    async (daemonInstance) => {
      const { channel, managed, closeAfterGrace } = await agentClosedWith([NOT_FOUND])
      Object.assign(channel, { daemonInstance })

      await expect(closeAfterGrace()).resolves.toEqual({ root: 'live', tree: null })
      expect(managed.rootVerdict).toBe('live')
    }
  )

  it('keeps the exit code of a relayExit that follows the confirmed close', async () => {
    const { relay, managed } = await agentClosedWith([{ closed: true }])

    const closing = managed.close()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(managed.rootVerdict).toBe('live')
    relay.sink().exit({ code: 7, signal: null, closed: true })
    await vi.advanceTimersByTimeAsync(1_000)

    await expect(closing).resolves.toEqual({ root: 'exited', tree: 'exited' })
    expect(managed.exitStatus).toMatchObject({ code: 7, relayStop: 'closed' })
  })
})
