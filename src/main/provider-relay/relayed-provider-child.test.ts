import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DaemonConnectionLostError,
  DaemonRequestNotWrittenError,
  DaemonRequestTimeoutError
} from '../daemon/protocol/daemon-errors'
import { JsonlRpcPeer } from '../jsonl-rpc/peer'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from './fake-provider-relay-channel.test-fixture'
import { RelayedProviderChild } from './relayed-provider-child'

const policy = () => ({ idleStopMs: null, markers: [] })

afterEach(() => vi.useRealTimers())

describe('relayed provider child', () => {
  it.each([
    { error: new DaemonRequestTimeoutError('No reply'), sent: ['hi\n'] },
    { error: new DaemonConnectionLostError('Connection lost'), sent: ['hi\n'] },
    { error: new DaemonRequestNotWrittenError(), sent: ['hi\n', 'hi\n'] }
  ])(
    'a write failing with $error.name during the attach is sent again only if it was never written',
    async ({ error, sent }) => {
      const attach = Promise.withResolvers<typeof EMPTY_RELAY_ATTACH>()
      const writes: string[] = []
      const { channel } = fakeProviderRelayChannel({
        attach: () => attach.promise,
        write: async (_, data) => {
          if (writes.push(data) === 1) {
            throw error
          }
        }
      })
      const child = new RelayedProviderChild({ channel, relayId: 'r', pid: 42, policy })
      child.stdin.on('error', () => {})
      const started = child.start(0)
      child.stdin.write('hi\n')
      attach.resolve(EMPTY_RELAY_ATTACH)
      await started
      await child.stdin.settled
      expect(writes).toEqual(sent)
    }
  )

  it.each(['retry', 'unbind', 'close'])(
    'settles a quiet replay after an ack timeout and %s',
    async (action) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let timedOut = false
      const attempted = Promise.withResolvers<void>()
      const relay = fakeProviderRelayChannel({
        attach: async () => {
          relay.emit('last')
          return { ...EMPTY_RELAY_ATTACH, replayThroughSeq: 1 }
        },
        ack: async () => {
          if (!timedOut) {
            timedOut = true
            attempted.resolve()
            throw new DaemonRequestTimeoutError('No reply')
          }
        }
      })
      const child = new RelayedProviderChild({
        channel: relay.channel,
        relayId: 'r',
        pid: 42,
        policy
      })
      child.stdout.resume()
      await child.start(0)
      const waiting = child.pendingReplay()
      await attempted.promise
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(child.pendingReplay()).toBe(waiting)
      expect(vi.getTimerCount()).toBe(1)
      if (action === 'retry') {
        await vi.advanceTimersToNextTimerAsync()
      } else if (action === 'unbind') {
        relay.sink().unbound()
      } else {
        await child.close()
      }
      await waiting
      expect(child.replayAcked()).toBe(action === 'retry')
      expect(child.pendingReplay()).toBeUndefined()
      expect(vi.getTimerCount()).toBe(0)
      relay.sink().unbound()
    }
  )

  it('releases one replay wait only after the daemon acknowledges the last line', async () => {
    const ack = Promise.withResolvers<void>()
    const sent = Promise.withResolvers<number>()
    const relay = fakeProviderRelayChannel({
      attach: async () => {
        relay.emit('last')
        return { ...EMPTY_RELAY_ATTACH, replayThroughSeq: 1 }
      },
      ack: async (_, seq) => {
        sent.resolve(seq)
        await ack.promise
      }
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r',
      pid: 42,
      policy
    })
    child.stdout.resume()
    await child.start(0)
    const waiting = child.pendingReplay()
    expect(await sent.promise).toBe(1)
    expect(child.pendingReplay()).toBe(waiting)
    expect(child.replayAcked()).toBe(false)
    ack.resolve()
    await waiting
    expect(child.pendingReplay()).toBeUndefined()
    relay.sink().exit({ code: 0, signal: null })
  })

  it('an agent that exits during the attach still hands on its last output before its exit', async () => {
    const relay = fakeProviderRelayChannel({
      // The daemon sends the held request, the spool after the cursor, then the exit, then replies.
      attach: async () => {
        relay.sink().line('relayPending', 3, 'ask')
        relay.sink().line('relayData', 2, 'two')
        relay.sink().line('relayData', 3, 'ask')
        relay.sink().exit({ code: 0, signal: null })
        return {
          replayThroughSeq: 3,
          pending: [3],
          maxClientRequestId: 7,
          initializeResultSent: false,
          stderrTail: '',
          exit: { code: 0, signal: null }
        }
      }
    })
    const { channel } = relay
    const child = new RelayedProviderChild({ channel, relayId: 'r', pid: 42, policy })
    const order: string[] = []
    child.stdout.on('data', (chunk: Buffer) => order.push(...chunk.toString().trim().split('\n')))
    child.on('exit', (code) => order.push(`exit:${code}`))

    await expect(child.start(1)).resolves.toMatchObject({ maxClientRequestId: 7 })
    await new Promise((resolve) => child.once('close', resolve))
    expect(order).toEqual(['ask', 'two', 'exit:0'])
    expect(child.exited).toEqual({ code: 0, signal: null })
  })

  it.each(['closed', 'paused'])('acks only what a %s reader takes before exit', async (state) => {
    // The exit fallback must not hide a wait for a reader that already left.
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const acks: number[] = []
    const { channel, emit, sink } = fakeProviderRelayChannel({
      attach: async () => EMPTY_RELAY_ATTACH,
      ack: async (_, seq) => acks.push(seq)
    })
    const child = new RelayedProviderChild({ channel, relayId: 'r', pid: 42, policy })
    const read: string[] = []
    const peer = new JsonlRpcPeer(child.stdout, child.stdin, { onRecord: (r) => read.push(r.type) })
    await child.start(0)
    const exited = once(child, 'exit')
    const inputClosed = once(child.stdin, 'close')
    const first = once(child.stdout, 'data')
    emit('{"type":"message_end"}')
    await first
    peer.pauseReading()
    emit('{"type":"turn_end"}')
    if (state === 'closed') {
      peer.close()
    }
    emit('{"type":"extension_ui_request"}')
    sink().exit({ code: 0, signal: null })
    await inputClosed
    peer.resumeReading()
    await exited

    expect(read).toEqual(
      state === 'closed' ? ['message_end'] : ['message_end', 'turn_end', 'extension_ui_request']
    )
    expect(acks).toEqual(state === 'closed' ? [1] : [3])
  })
})
