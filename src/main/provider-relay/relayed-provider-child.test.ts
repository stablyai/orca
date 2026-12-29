import { afterEach, describe, expect, it, vi } from 'vitest'
import { JsonlRpcPeer } from '../jsonl-rpc/peer'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from './fake-provider-relay-channel.test-fixture'
import { RelayedProviderChild } from './relayed-provider-child'

const policy = () => ({ idleStopMs: null, markers: [] })

afterEach(() => vi.useRealTimers())

describe('relayed provider child', () => {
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

  // Orca's own shutdown runs out of time on this wait, and a pending server update is then dropped.
  it('an agent that prints one more line after its reader closed still ends at once', async () => {
    // The clock stands still, so only the exit itself can end the wait.
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const relay = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
    const { channel } = relay
    const child = new RelayedProviderChild({ channel, relayId: 'r', pid: 42, policy })
    const peer = new JsonlRpcPeer(child.stdout, child.stdin)
    await child.start(0)
    const exited = new Promise((resolve) => child.once('exit', resolve))

    peer.close()
    relay.emit('{"type":"extension_ui_request"}')
    relay.sink().exit({ code: 0, signal: null })
    expect(await exited).toBe(0)
  })
})
