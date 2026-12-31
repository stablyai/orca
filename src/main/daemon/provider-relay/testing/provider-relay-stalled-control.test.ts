import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { jsonObject } from '#shared/json-stream/json-value-property'
import { ProviderRelayChannel } from '../../../provider-relay/provider-relay-channel'
import {
  RELAYED_CHILD_HANDED_OFF,
  RelayedProviderChild
} from '../../../provider-relay/relayed-provider-child'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import { DaemonRequestTimeoutError } from '../../protocol/daemon-errors'
import type { ProviderRelayListResult } from '../../protocol/daemon-provider-relay-protocol'
import { DaemonServer } from '../../server/daemon-server'
import { DaemonClient } from '../../transport/client/daemon-client'
import { ProviderRelay } from '../provider-relay'

async function withDaemon(run: (rig: ReturnType<typeof daemonFixture>) => Promise<void>) {
  const rig = daemonFixture()
  try {
    await rig.server.start()
    await rig.client.ensureConnected()
    await run(rig)
  } finally {
    vi.useRealTimers()
    rig.client.disconnect()
    await rig.server.shutdown()
    rmSync(rig.dir, { recursive: true, force: true })
  }
}

function daemonFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'relay-stalled-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'token')
  const server = new DaemonServer({
    socketPath,
    tokenPath,
    spawnSubprocess: () => {
      throw new Error('No PTY expected')
    }
  })
  const client = new DaemonClient({ socketPath, tokenPath })
  const addRelay = (
    relayId: string,
    opts?: {
      stderrTail?: () => string
      onClose?: (
        stdout: PassThrough,
        emitExit: (exit: { code: number | null; signal: NodeJS.Signals | null }) => void
      ) => Promise<void>
    }
  ) => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    let exitHandler:
      | ((exit: { code: number | null; signal: NodeJS.Signals | null }) => void)
      | null = null
    const emitExit = (exit: { code: number | null; signal: NodeJS.Signals | null }) => {
      exitHandler?.(exit)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the agent process is stubbed.
    const managed = {
      child: { stdin, stdout },
      onExit: (cb: (exit: { code: number | null; signal: NodeJS.Signals | null }) => void) => {
        exitHandler = cb
      },
      stderrTail: opts?.stderrTail ?? (() => ''),
      close: async () => {
        await opts?.onClose?.(stdout, emitExit)
        return { root: 'exited', tree: 'exited' }
      }
    } as unknown as ManagedProviderProcess
    const relay = new ProviderRelay({
      relayId,
      chatKey: relayId,
      spoolPath: join(dir, `${relayId}.ndjson`),
      managed,
      onSettled: () => {},
      onDetached: () => {}
    })
    server['relays']['relays'].set(relayId, relay)
    return { relay, stdin, stdout, emitExit }
  }
  const control = () => {
    const socket = server['connections'].get(client.clientId)?.controlSocket
    if (!socket) {
      throw new Error('Expected an open control socket')
    }
    return socket
  }
  return { dir, server, client, addRelay, control }
}

it.skipIf(process.platform === 'win32')(
  'reports a failed reattach when the socket drops again',
  () =>
    withDaemon(async ({ client, addRelay, control }) => {
      addRelay('twice')
      const channel = new ProviderRelayChannel(client)
      const child = new RelayedProviderChild({
        channel,
        relayId: 'twice',
        pid: 42,
        policy: () => ({ idleStopMs: null, markers: [] })
      })
      await child.start(0)
      const attaching = Promise.withResolvers<void>()
      const request = client.request.bind(client)
      vi.spyOn(client, 'request').mockImplementation((...args) => {
        if (args[0] === 'relayAttach') {
          control().pause()
          attaching.resolve()
        }
        return request(...args)
      })
      control().destroy()
      await attaching.promise
      control().destroy()
      await vi.waitFor(() => expect(child.outcomeLost).toBe(true))
      await vi.waitFor(() => expect(channel.bound).toBe(false))
    })
)

it.skipIf(process.platform === 'win32').each([
  { type: 'relayAck', seq: 16 },
  { type: 'relayAcks', seq: 16 },
  { type: 'relayAcks', seq: 2 }
])('applies a timed-out $type through $seq in order after six asks', ({ type, seq }) =>
  withDaemon(async ({ client, addRelay, control }) => {
    const relayId = 'stalled'
    const { relay, stdout } = addRelay(relayId)
    const received: number[] = []
    const asked: number[] = []
    client.onEvent((value) => {
      const event = jsonObject(value)
      const seq = jsonObject(event?.payload)?.seq
      if (event?.sessionId !== relayId || typeof seq !== 'number') {
        return
      }
      if (event.event === 'relayData') {
        received.push(seq)
      } else if (event.event === 'relayAckWanted') {
        asked.push(seq)
      }
    })
    await client.request('relayAttach', { relayId, fromSeq: 0 })

    // Stall reading the control socket only. Neither socket is replaced or disconnected.
    const socket = control()
    socket.pause()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    for (let i = 0; i < 16; i++) {
      stdout.write(`${'x'.repeat(64 * 1024)}\n`)
    }
    expect(stdout.isPaused()).toBe(true)
    await vi.waitFor(() => expect(received.at(-1)).toBe(16))

    const ack = { relayId, seq }
    const timedOut = expect(
      client.request(type, type === 'relayAck' ? ack : { acks: [ack] }, 10_000)
    ).rejects.toBeInstanceOf(DaemonRequestTimeoutError)
    await vi.advanceTimersByTimeAsync(100 * 60_000)
    await timedOut
    await vi.waitFor(() => expect(asked.filter((seq) => seq === 16)).toHaveLength(6))
    expect(relay.info().ackedSeq).toBe(0)
    expect(stdout.isPaused()).toBe(true)
    stdout.write('after the stall\n')

    // The next control request must observe the earlier ack, even though its reply expired.
    const listing = client.request<ProviderRelayListResult>('relayList', { relayIds: [relayId] })
    socket.resume()
    expect((await listing).relays).toEqual([expect.objectContaining({ relayId, ackedSeq: seq })])
    if (seq < 16) {
      expect(stdout.isPaused()).toBe(true)
      await vi.advanceTimersByTimeAsync(100 * 60_000)
      await vi.waitFor(() => expect(asked.filter((seq) => seq === 16)).toHaveLength(12))
      await client.request('relayAck', { relayId, seq: 16 })
    }
    vi.useRealTimers()
    await vi.waitFor(() => expect(received.at(-1)).toBe(17))
    expect(stdout.isPaused()).toBe(false)
  })
)

it.skipIf(process.platform === 'win32')(
  'keeps an agent’s input working through a stall longer than any seen, and writes the message once',
  () =>
    withDaemon(async ({ client, addRelay, control }) => {
      const { stdin } = addRelay('typed-to')
      const child = new RelayedProviderChild({
        channel: new ProviderRelayChannel(client),
        relayId: 'typed-to',
        pid: 42,
        policy: () => ({ idleStopMs: null, markers: [] })
      })
      await child.start(0)
      const broke = vi.fn()
      child.stdin.on('error', broke)
      const socket = control()
      socket.pause()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      child.stdin.write('during the stall\n')
      await vi.advanceTimersByTimeAsync(60_000)
      socket.resume()
      vi.useRealTimers()
      child.stdin.write('after the stall\n')
      let text = ''
      stdin.on('data', (chunk: Buffer) => (text += chunk.toString()))
      await vi.waitFor(() => expect(text).toBe('during the stall\nafter the stall\n'))
      expect(broke).not.toHaveBeenCalled()
    })
)

it.skipIf(process.platform === 'win32')(
  'hands an agent over within quit’s deadline while a write is stuck, and the write arrives once',
  () =>
    withDaemon(async ({ client, addRelay, control }) => {
      const { relay, stdin } = addRelay('quit-with')
      const child = new RelayedProviderChild({
        channel: new ProviderRelayChannel(client),
        relayId: 'quit-with',
        pid: 42,
        policy: () => ({ idleStopMs: null, markers: [] })
      })
      await child.start(0)
      child.stdin.on('error', () => {})
      const handedOff = vi.fn()
      child.on(RELAYED_CHILD_HANDED_OFF, handedOff)
      const requests = vi.spyOn(client, 'request')
      const socket = control()
      socket.pause()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
      child.stdin.write('during the stall\n')
      await vi.advanceTimersByTimeAsync(3_000)
      const detached = child.detach({ idleStopMs: null, markers: [] })
      await vi.advanceTimersByTimeAsync(7_000)
      expect(handedOff).toHaveBeenCalledOnce()
      await child.close()
      socket.resume()
      vi.useRealTimers()
      await detached
      let text = ''
      stdin.on('data', (chunk: Buffer) => (text += chunk.toString()))
      await vi.waitFor(() => expect(text).toBe('during the stall\n'))
      expect(requests.mock.calls.map(([type]) => type)).not.toContain('relayClose')
      expect(relay.info().exit).toBeNull()
    })
)

it.skipIf(process.platform === 'win32').each(['unbind', 'detach', 'disconnect', 'socket close'])(
  'discards an old batched ack on %s without interfering with other relays',
  (end) =>
    withDaemon(async ({ client, control, addRelay }) => {
      const { relay, stdout } = addRelay('primary')
      const sibling = addRelay('sibling')
      const channel = new ProviderRelayChannel(client)
      const child = (relayId: string) =>
        new RelayedProviderChild({
          channel,
          relayId,
          pid: 42,
          policy: () => ({ idleStopMs: null, markers: [] })
        })
      const primaryChild = child('primary')
      const siblingChild = child('sibling')
      await Promise.all([primaryChild.start(0), siblingChild.start(0)])
      const requests = vi.spyOn(client, 'request')
      const batching = Promise.withResolvers<void>()
      const ack = channel.ack.bind(channel)
      vi.spyOn(channel, 'ack').mockImplementation((...args) => {
        const reply = ack(...args)
        if (args[0] === 'primary') {
          batching.resolve()
        }
        return reply
      })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const primaryData = new Promise((resolve) => primaryChild.stdout.once('data', resolve))
      stdout.write('old ack\n')
      await primaryData
      const stalledAck = primaryChild.settle()
      await batching.promise
      if (end === 'unbind') {
        channel.release('primary')
      } else if (end === 'detach') {
        const finalAck = primaryChild.detach({ idleStopMs: null, markers: [] })
        await vi.waitFor(() => expect(channel.ack).toHaveBeenCalledTimes(2))
        await vi.advanceTimersByTimeAsync(25)
        await finalAck
      } else if (end === 'disconnect') {
        client.disconnect()
      } else {
        const reconnected = Promise.withResolvers<void>()
        const stopListening = client.connectedListeners.add(() => reconnected.resolve())
        control().destroy()
        await reconnected.promise
        stopListening()
        await vi.waitFor(() => expect(relay.info().ackedSeq).toBe(1), { timeout: 2_000 })
      }
      await vi.advanceTimersByTimeAsync(3_000)
      await stalledAck
      expect(vi.getTimerCount()).toBe(0)
      const calls = requests.mock.calls.filter(
        ([type]) => type === 'relayAck' || type === 'relayAcks'
      )
      const finalPrimaryAck = end === 'detach' || end === 'socket close'
      expect(calls.map(([, payload]) => payload)).toEqual(
        finalPrimaryAck ? [{ relayId: 'primary', seq: 1 }] : []
      )
      if (end === 'disconnect') {
        expect(client.isConnected()).toBe(false)
        return
      }
      const siblingData = new Promise((resolve) => siblingChild.stdout.once('data', resolve))
      sibling.stdout.write('still running\n')
      await siblingData
      const siblingAck = siblingChild.settle()
      await vi.waitFor(() => expect(channel.ack).toHaveBeenCalledTimes(finalPrimaryAck ? 3 : 2))
      await vi.advanceTimersByTimeAsync(25)
      await siblingAck
      expect(sibling.relay.info().ackedSeq).toBe(1)
      expect(vi.getTimerCount()).toBe(0)
    })
)

it.skipIf(process.platform === 'win32')(
  'preserves tail output and delivers one relayExit when closing a busy paused relay',
  () =>
    withDaemon(async ({ client, addRelay }) => {
      const { stdout } = addRelay('busy-close', {
        onClose: async (stream, emitExit) => {
          stream.write('tail-before-exit\n')
          stream.end()
          emitExit({ code: 0, signal: null })
        }
      })
      const channel = new ProviderRelayChannel(client)
      const barrier = Promise.withResolvers<boolean>()
      const child = new RelayedProviderChild({
        channel,
        relayId: 'busy-close',
        pid: 42,
        policy: () => ({ idleStopMs: null, markers: [] }),
        durable: () => barrier.promise
      })
      const lines: string[] = []
      const exits: (number | null)[] = []
      child.stdout.on('data', (chunk: Buffer) => {
        lines.push(...chunk.toString().split('\n').filter(Boolean))
      })
      child.on('exit', (code) => exits.push(code))
      await child.start(0)

      for (let i = 0; i < 16; i++) {
        stdout.write(`${'x'.repeat(64 * 1024)}\n`)
      }
      expect(stdout.isPaused()).toBe(true)
      await vi.waitFor(() => expect(lines).toHaveLength(16))

      const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
      await child.close()
      barrier.resolve(true)
      await vi.waitFor(() => expect(lines.at(-1)).toBe('tail-before-exit'), { timeout: 2_000 })
      await closed
      expect(exits).toEqual([0])
      expect(child.outcomeLost).toBeUndefined()
      await vi.waitFor(async () => {
        const listing = await client.request<ProviderRelayListResult>('relayList', {
          relayIds: ['busy-close']
        })
        expect(listing.relays).toEqual([])
      })
    })
)
