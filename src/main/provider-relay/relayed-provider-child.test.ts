import { describe, expect, it, vi } from 'vitest'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from './fake-provider-relay-channel.test-fixture'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import { RelayedProviderChild } from './relayed-provider-child'
import { createProviderRecordReader } from '../provider-process/provider-record-reader'
import {
  CODEX_RELAY_CONTINUATION_RETIRED,
  CODEX_RELAY_ITEM_CONTINUATION,
  codexRelayContinuedItemId
} from '../codex/app-server/codex-relay-item-continuation'

const policy = () => ({ idleStopMs: null, markers: [] })
/** Enough event-loop turns for every write, ack and exit already queued to play out. */
const turns = async () => {
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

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

  it('an agent that exits while its output is held for a reattach waits for the chat, then ends', async () => {
    const acks: number[] = []
    const relay = fakeProviderRelayChannel({
      attach: async () => {
        relay.sink().line('relayData', 5, 'five')
        return {
          replayThroughSeq: 5,
          pending: [],
          maxClientRequestId: null,
          initializeResultSent: false,
          stderrTail: '',
          exit: null
        }
      },
      ack: async (_relayId: string, seq: number) => {
        acks.push(seq)
        return {}
      }
    })
    const { channel } = relay
    const child = new RelayedProviderChild({
      channel,
      relayId: 'r',
      pid: 42,
      policy,
      passWhileHeld: () => false
    })
    const order: string[] = []
    child.stdout.on('data', (chunk: Buffer) => order.push(...chunk.toString().trim().split('\n')))
    child.on('exit', (code) => order.push(`exit:${code}`))
    await child.start(4)
    relay.sink().line('relayData', 6, 'six')
    relay.sink().exit({ code: 0, signal: null })
    await turns()
    // The chat isn't ready yet: nothing reaches it, nothing is acked, and it hasn't ended.
    expect(order).toEqual([])
    expect(acks).toEqual([])
    expect(child.exited).toBeNull()

    child.releaseOutput()
    await new Promise((resolve) => child.once('close', resolve))
    expect(order).toEqual(['five', 'six', 'exit:0'])
    expect(acks).toEqual([6])
  })

  it('a paused reader hears of the exit only after it took the last lines', async () => {
    const relay = fakeProviderRelayChannel({
      attach: async () => EMPTY_RELAY_ATTACH
    })
    const { channel } = relay
    const child = new RelayedProviderChild({ channel, relayId: 'r', pid: 42, policy })
    const order: string[] = []
    // The journal drains after the first record, so the reader pauses there.
    const reader = createProviderRecordReader({
      stdout: child.stdout,
      onRecord: (record) => {
        order.push(String(jsonProperty(record, 'n')))
        if (order.length === 1) {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    child.on('exit', (code) => order.push(`exit:${code}`))
    await child.start(0)
    for (const n of [1, 2, 3]) {
      relay.sink().line('relayData', n, JSON.stringify({ n }))
    }
    relay.sink().exit({ code: 0, signal: null })
    await turns()
    expect(order).toEqual(['1'])
    reader.resume()
    await new Promise((resolve) => child.once('close', resolve))
    expect(order).toEqual(['1', '2', '3', 'exit:0'])
  })

  it("a reattach reads the agent's initialize answer even when its stream event lands after the reply", async () => {
    const relay = fakeProviderRelayChannel({
      // The stream socket's preamble may land after the control socket's reply.
      attach: async () => {
        setTimeout(() => relay.sink().line('relayInitialize', 0, '{"id":1,"result":{}}'), 5)
        setTimeout(() => relay.sink().line('relayPending', 3, 'ask'), 5)
        return {
          replayThroughSeq: 3,
          pending: [3],
          maxClientRequestId: 1,
          initializeResultSent: true,
          stderrTail: '',
          exit: null
        }
      }
    })
    const { channel } = relay
    const child = new RelayedProviderChild({ channel, relayId: 'r', pid: 42, policy })
    await child.start(2)
    expect(child.initializeLine).toBe('{"id":1,"result":{}}')
  })

  it('bounds waiting on a paused replay when the agent exits, while unpaused replay drains all records before exit', async () => {
    // Paused replay: daemon reports exit while reader stays paused after record 1 of 3.
    const pausedRelay = fakeProviderRelayChannel({
      attach: async () => EMPTY_RELAY_ATTACH
    })
    const pausedChild = new RelayedProviderChild({
      channel: pausedRelay.channel,
      relayId: 'r-paused',
      pid: 42,
      policy,
      passWhileHeld: () => false,
      exitDrainWaitMs: 50
    })
    const pausedSeen: string[] = []
    const pausedReader = createProviderRecordReader({
      stdout: pausedChild.stdout,
      onRecord: (record) => {
        pausedSeen.push(String(jsonProperty(record, 'n')))
        if (pausedSeen.length === 1) {
          pausedReader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    await pausedChild.start(0)
    await turns()
    for (const n of [1, 2, 3]) {
      pausedRelay.sink().line('relayData', n, JSON.stringify({ n }))
    }
    const pausedClosed = new Promise<number | null>((resolve) =>
      pausedChild.once('close', (code: number | null) => resolve(code))
    )
    pausedChild.releaseOutput()
    await turns()
    expect(pausedSeen).toEqual(['1'])

    pausedRelay.sink().exit({ code: 0, signal: null })
    expect(await pausedClosed).toBe(0)
    expect(pausedChild.exited).toEqual({ code: 0, signal: null })
    expect(pausedSeen).toEqual(['1'])

    // Explicit close() while paused also establishes exit cleanly.
    const closeRelay = fakeProviderRelayChannel({
      attach: async () => EMPTY_RELAY_ATTACH,
      close: async () => {
        closeRelay.sink().exit({ code: 0, signal: null })
      }
    })
    const closeChild = new RelayedProviderChild({
      channel: closeRelay.channel,
      relayId: 'r-close',
      pid: 43,
      policy,
      passWhileHeld: () => false,
      exitDrainWaitMs: 50
    })
    const closeSeen: string[] = []
    const closeReader = createProviderRecordReader({
      stdout: closeChild.stdout,
      onRecord: (record) => {
        closeSeen.push(String(jsonProperty(record, 'n')))
        if (closeSeen.length === 1) {
          closeReader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    await closeChild.start(0)
    await turns()
    for (const n of [1, 2, 3]) {
      closeRelay.sink().line('relayData', n, JSON.stringify({ n }))
    }
    const closeFinished = new Promise<number | null>((resolve) =>
      closeChild.once('close', (code: number | null) => resolve(code))
    )
    await closeChild.close()
    expect(await closeFinished).toBe(0)
    expect(closeChild.exited).toEqual({ code: 0, signal: null })

    // Unpaused replay still drains all records before emitting exit.
    const unpausedRelay = fakeProviderRelayChannel({
      attach: async () => EMPTY_RELAY_ATTACH
    })
    const unpausedChild = new RelayedProviderChild({
      channel: unpausedRelay.channel,
      relayId: 'r-unpaused',
      pid: 44,
      policy,
      passWhileHeld: () => false,
      exitDrainWaitMs: 50
    })
    const unpausedOrder: string[] = []
    createProviderRecordReader({
      stdout: unpausedChild.stdout,
      onRecord: (record) => {
        unpausedOrder.push(String(jsonProperty(record, 'n')))
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    unpausedChild.on('exit', (code) => unpausedOrder.push(`exit:${code}`))
    await unpausedChild.start(0)
    await turns()
    for (const n of [1, 2, 3]) {
      unpausedRelay.sink().line('relayData', n, JSON.stringify({ n }))
    }
    unpausedRelay.sink().exit({ code: 0, signal: null })
    const unpausedClosed = new Promise<void>((resolve) => unpausedChild.once('close', resolve))
    unpausedChild.releaseOutput()
    await unpausedClosed
    expect(unpausedOrder).toEqual(['1', '2', '3', 'exit:0'])
  })

  it('retires every continuation row cleanly when a second held-output cap cut fires during paused release', async () => {
    const relay = fakeProviderRelayChannel({
      attach: async () => EMPTY_RELAY_ATTACH
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r',
      pid: 45,
      policy,
      passWhileHeld: () => false,
      continuation: CODEX_RELAY_ITEM_CONTINUATION,
      heldMaxChars: 1_024
    })
    const activeContinuations = new Set<string>()
    let pausedOnce = false
    const reader = createProviderRecordReader({
      stdout: child.stdout,
      onRecord: (record) => {
        const method = jsonProperty(record, 'method')
        const params = jsonProperty(record, 'params')
        const itemId = jsonProperty(params, 'itemId')
        const nestedId = jsonProperty(jsonProperty(params, 'item'), 'id')
        const id =
          typeof itemId === 'string' ? itemId : typeof nestedId === 'string' ? nestedId : null
        if (method === CODEX_RELAY_CONTINUATION_RETIRED && id) {
          activeContinuations.delete(id)
          return
        }
        if (id && codexRelayContinuedItemId(id) !== null) {
          activeContinuations.add(id)
          if (!pausedOnce) {
            pausedOnce = true
            reader.pause()
          }
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    await child.start(0)
    await turns()

    const delta = (seq: number) =>
      JSON.stringify({
        method: 'item/agentMessage/delta',
        params: { threadId: 't1', itemId: 'm', delta: `${seq}:${'a'.repeat(180)}` }
      })
    // Trigger first cap cut before release so `m` continues on a continuation row.
    relay.sink().line(
      'relayData',
      1,
      JSON.stringify({
        method: 'item/started',
        params: { threadId: 't1', item: { id: 'm', type: 'agentMessage', status: 'inProgress' } }
      })
    )
    for (let seq = 2; seq <= 12; seq += 1) {
      relay.sink().line('relayData', seq, delta(seq))
    }

    child.releaseOutput()
    await turns()
    expect(pausedOnce).toBe(true)
    expect(activeContinuations.size).toBe(1)

    // Accumulate enough output while paused to trigger a second cap cut during release.
    for (let seq = 13; seq <= 40; seq += 1) {
      relay.sink().line('relayData', seq, delta(seq))
    }
    relay.sink().line(
      'relayData',
      41,
      JSON.stringify({
        method: 'item/completed',
        params: {
          threadId: 't1',
          item: { id: 'm', type: 'agentMessage', status: 'completed', text: 'full answer' }
        }
      })
    )

    reader.resume()
    await turns()
    expect([...activeContinuations]).toEqual([])
  })

  it('delivers 100/100 records on an unpaused multi-slice replay spanning past exitDrainWaitMs, while a stalled replay times out and clears held payload', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const waitMs = 30
      const pad = 'x'.repeat(2_048)

      // (a) Unpaused multi-slice replay spanning > waitMs delivers 100/100 records before exit.
      const flowingRelay = fakeProviderRelayChannel({
        attach: async () => EMPTY_RELAY_ATTACH
      })
      const flowingChild = new RelayedProviderChild({
        channel: flowingRelay.channel,
        relayId: 'r-flowing',
        pid: 46,
        policy,
        passWhileHeld: () => false,
        exitDrainWaitMs: waitMs
      })
      const flowingOrder: string[] = []
      let elapsedMs = 0
      createProviderRecordReader({
        stdout: flowingChild.stdout,
        onRecord: (record) => {
          const n = Number(jsonProperty(record, 'n'))
          flowingOrder.push(String(n))
          // Advance past waitMs across slices (60 ms > 30 ms) without pausing the reader.
          if (n === 1 || n === 35 || n === 70) {
            elapsedMs += 20
            vi.advanceTimersByTime(20)
          }
        },
        onRejected: () => {},
        onFatal: () => {}
      })
      flowingChild.on('exit', (code) => flowingOrder.push(`exit:${code}`))
      await flowingChild.start(0)
      await turns()
      for (let n = 1; n <= 100; n += 1) {
        flowingRelay.sink().line('relayData', n, JSON.stringify({ n, pad }))
      }
      flowingRelay.sink().exit({ code: 0, signal: null })
      const flowingClosed = new Promise<void>((resolve) => flowingChild.once('close', resolve))
      flowingChild.releaseOutput()
      await flowingClosed
      expect(elapsedMs).toBeGreaterThan(waitMs)
      expect(flowingOrder).toHaveLength(101)
      expect(flowingOrder[0]).toBe('1')
      expect(flowingOrder[99]).toBe('100')
      expect(flowingOrder[100]).toBe('exit:0')

      // (b) Paused/stalled replay hits the stall deadline, clears local held payload, leaves unread unacked, and emits exit.
      const stalledAcks: number[] = []
      const stalledRelay = fakeProviderRelayChannel({
        attach: async () => EMPTY_RELAY_ATTACH,
        ack: async (_relayId: string, seq: number) => {
          stalledAcks.push(seq)
          return {}
        }
      })
      const stalledChild = new RelayedProviderChild({
        channel: stalledRelay.channel,
        relayId: 'r-stalled',
        pid: 47,
        policy,
        passWhileHeld: () => false,
        exitDrainWaitMs: waitMs
      })
      const stalledSeen: string[] = []
      const stalledReader = createProviderRecordReader({
        stdout: stalledChild.stdout,
        onRecord: (record) => {
          stalledSeen.push(String(jsonProperty(record, 'n')))
          if (stalledSeen.length === 1) {
            stalledReader.pause()
          }
        },
        onRejected: () => {},
        onFatal: () => {}
      })
      await stalledChild.start(0)
      await turns()
      for (let n = 1; n <= 100; n += 1) {
        stalledRelay.sink().line('relayData', n, JSON.stringify({ n, pad }))
      }
      const stalledClosed = new Promise<number | null>((resolve) =>
        stalledChild.once('close', (code: number | null) => resolve(code))
      )
      stalledChild.releaseOutput()
      await turns()
      expect(stalledSeen).toEqual(['1'])
      expect(stalledChild.heldStats().entries).toBe(99)
      expect(stalledChild.heldStats().chars).toBeGreaterThan(0)

      stalledRelay.sink().exit({ code: 7, signal: null })
      await vi.advanceTimersByTimeAsync(waitMs)
      expect(await stalledClosed).toBe(7)
      expect(stalledChild.exited).toEqual({ code: 7, signal: null })
      expect(stalledSeen).toEqual(['1'])
      expect(stalledChild.heldStats()).toEqual({ entries: 0, chars: 0 })
      expect(stalledAcks.every((seq) => seq <= 1)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('emits exit when daemon exits after stdout closes during held replay', async () => {
    const relay = fakeProviderRelayChannel({
      attach: async () => EMPTY_RELAY_ATTACH
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r-stdout-close-exit',
      pid: 101,
      policy,
      passWhileHeld: () => false,
      exitDrainWaitMs: 30
    })
    const exitEvents: { code: number | null; signal: NodeJS.Signals | null }[] = []
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      exitEvents.push({ code, signal })
    })

    let chunks = 0
    child.stdout.on('data', () => {
      chunks += 1
      if (chunks === 1) {
        child.stdout.destroy()
      }
    })

    await child.start(0)
    await turns()
    for (let seq = 1; seq <= 10; seq += 1) {
      relay.sink().line('relayData', seq, JSON.stringify({ seq }))
    }

    child.releaseOutput()
    await turns()

    relay.sink().exit({ code: 0, signal: null })
    await turns()

    expect(child.exited).toEqual({ code: 0, signal: null })
    expect(exitEvents).toEqual([{ code: 0, signal: null }])
  })

  it('preserves local held-cut continuation created before attach() resolves', async () => {
    const codexDelta = (seq: number) =>
      JSON.stringify({
        method: 'item/agentMessage/delta',
        params: { threadId: 't1', itemId: 'm', delta: `${seq}:${'a'.repeat(180)}` }
      })
    const relay = fakeProviderRelayChannel({
      attach: async () => {
        relay.sink().line(
          'relayData',
          1,
          JSON.stringify({
            method: 'item/started',
            params: {
              threadId: 't1',
              item: { id: 'm', type: 'agentMessage', status: 'inProgress' }
            }
          })
        )
        for (let seq = 2; seq <= 12; seq += 1) {
          relay.sink().line('relayData', seq, codexDelta(seq))
        }
        return {
          ...EMPTY_RELAY_ATTACH,
          replayThroughSeq: 12
        }
      }
    })

    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r-early-cut',
      pid: 105,
      policy,
      passWhileHeld: () => false,
      continuation: CODEX_RELAY_ITEM_CONTINUATION,
      heldMaxChars: 512
    })

    const emittedItemIds: string[] = []
    createProviderRecordReader({
      stdout: child.stdout,
      onRecord: (record) => {
        if (jsonProperty(record, 'method') === 'item/agentMessage/delta') {
          const itemId = jsonProperty(jsonProperty(record, 'params'), 'itemId')
          if (typeof itemId === 'string') {
            emittedItemIds.push(itemId)
          }
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })

    await child.start(0)
    child.releaseOutput()
    await turns()

    expect(emittedItemIds.length).toBeGreaterThan(0)
    expect(emittedItemIds.every((id) => codexRelayContinuedItemId(id) !== null)).toBe(true)
  })

  it('prevents a parked-exit timeout from ending the child during detach handoff', async () => {
    vi.useFakeTimers()
    try {
      const relay = fakeProviderRelayChannel({
        attach: async () => EMPTY_RELAY_ATTACH,
        detach: async () => {}
      })
      let resolveDurable!: (ok: boolean) => void
      const child = new RelayedProviderChild({
        channel: relay.channel,
        relayId: 'r-detach-race',
        pid: 109,
        policy,
        passWhileHeld: () => false,
        exitDrainWaitMs: 25,
        durable: () => new Promise<boolean>((resolve) => (resolveDurable = resolve))
      })
      const events: string[] = []
      child.on('exit', () => events.push('exit'))
      child.on('handedOff', () => events.push('handedOff'))

      const reader = createProviderRecordReader({
        stdout: child.stdout,
        onRecord: () => reader.pause(),
        onRejected: () => {},
        onFatal: () => {}
      })
      await child.start(0)
      await vi.advanceTimersByTimeAsync(0)
      relay.sink().line('relayData', 1, JSON.stringify({ n: 1 }))
      relay.sink().line('relayData', 2, JSON.stringify({ n: 2 }))
      child.releaseOutput()
      await vi.advanceTimersByTimeAsync(0)

      // Park exit while stalled, then start detach before the parked-exit timeout fires.
      relay.sink().exit({ code: 0, signal: null })
      const detaching = child.detach(policy(), 100)
      await vi.advanceTimersByTimeAsync(60)
      resolveDurable(true)
      await vi.advanceTimersByTimeAsync(60)
      await detaching

      expect(child.handedOff).toBe(true)
      expect(child.exited).toBeNull()
      expect(events).toEqual(['handedOff'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('freezes the held replay pump before detach settle so resumed reads cannot outrun the final ack', async () => {
    const acks: number[] = []
    let resolveAck!: () => void
    const relay = fakeProviderRelayChannel({
      attach: async () => EMPTY_RELAY_ATTACH,
      ack: async (_relayId: string, seq: number) => {
        acks.push(seq)
        await new Promise<void>((resolve) => {
          resolveAck = resolve
        })
        return {}
      },
      detach: async () => {}
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r-detach-freeze',
      pid: 110,
      policy,
      passWhileHeld: () => false
    })
    const seen: number[] = []
    const reader = createProviderRecordReader({
      stdout: child.stdout,
      onRecord: (record) => {
        const n = Number(jsonProperty(record, 'n'))
        seen.push(n)
        if (n === 1) {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    await child.start(0)
    await turns()
    relay.sink().line('relayData', 1, JSON.stringify({ n: 1 }))
    relay.sink().line('relayData', 2, JSON.stringify({ n: 2 }))
    child.releaseOutput()
    await turns()
    expect(seen).toEqual([1])

    const detaching = child.detach(policy(), 100)
    await turns()
    // Resuming the reader while the final handoff ack is in flight must not pump seq 2.
    reader.resume()
    await turns()
    resolveAck()
    await detaching

    expect(seen).toEqual([1])
    expect(acks).toEqual([1])
  })

  it('keeps handoff freeze permanent when close() or kill() arrives during detach final ack', async () => {
    for (const action of ['close', 'kill'] as const) {
      const acks: number[] = []
      let resolveAck!: () => void
      const relay = fakeProviderRelayChannel({
        attach: async () => EMPTY_RELAY_ATTACH,
        ack: async (_relayId: string, seq: number) => {
          acks.push(seq)
          await new Promise<void>((resolve) => {
            resolveAck = resolve
          })
          return {}
        },
        detach: async () => {}
      })
      const child = new RelayedProviderChild({
        channel: relay.channel,
        relayId: `r-detach-${action}`,
        pid: 111,
        policy,
        passWhileHeld: () => false
      })
      const seen: number[] = []
      const reader = createProviderRecordReader({
        stdout: child.stdout,
        onRecord: (record) => {
          const n = Number(jsonProperty(record, 'n'))
          seen.push(n)
          if (n === 1) {
            reader.pause()
          }
        },
        onRejected: () => {},
        onFatal: () => {}
      })
      await child.start(0)
      await turns()
      relay.sink().line('relayData', 1, JSON.stringify({ n: 1 }))
      relay.sink().line('relayData', 2, JSON.stringify({ n: 2 }))
      child.releaseOutput()
      await turns()
      expect(seen).toEqual([1])

      const detaching = child.detach(policy(), 100)
      await turns()
      reader.resume()
      if (action === 'close') {
        await child.close()
      } else {
        expect(child.kill()).toBe(false)
      }
      await turns()
      resolveAck()
      await detaching

      expect(seen).toEqual([1])
      expect(acks).toEqual([1])
    }
  })
})
