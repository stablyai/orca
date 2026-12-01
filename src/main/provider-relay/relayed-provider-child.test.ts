import { describe, expect, it } from 'vitest'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from './fake-provider-relay-channel.test-fixture'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import {
  CODEX_RELAY_ITEM_CONTINUATION,
  codexRelayContinuedItemId
} from '../codex/app-server/codex-relay-item-continuation'
import { RelayedProviderChild } from './relayed-provider-child'
import { createProviderRecordReader } from '../provider-process/provider-record-reader'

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

  it('emits exit when daemon exits after stdout is destroyed during held replay', async () => {
    const relay = fakeProviderRelayChannel({
      attach: async () => EMPTY_RELAY_ATTACH
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r-destroy',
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
    await new Promise((resolve) => child.once('close', resolve))

    expect(chunks).toBe(1)
    expect(child.exited).toEqual({ code: 0, signal: null })
    expect(exitEvents).toEqual([{ code: 0, signal: null }])
  })

  it('preserves a pre-release local held-cut continuation created before attach() resolves', async () => {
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
      relayId: 'r-precut',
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

    const continuedCount = emittedItemIds.filter(
      (id) => codexRelayContinuedItemId(id) !== null
    ).length
    const rawOriginalCount = emittedItemIds.filter((id) => id === 'm').length
    expect(emittedItemIds.length).toBeGreaterThan(0)
    expect(rawOriginalCount).toBe(0)
    expect(continuedCount).toBe(emittedItemIds.length)
  })

  it('keeps handoff freeze permanent when close() or kill() runs during a blocked detach() final ack', async () => {
    let releaseAck!: () => void
    let closeCalls = 0
    const relay = fakeProviderRelayChannel({
      attach: async () => EMPTY_RELAY_ATTACH,
      ack: () =>
        new Promise<Record<string, never>>((resolve) => {
          releaseAck = () => resolve({})
        }),
      close: async () => {
        closeCalls += 1
        return {}
      }
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r-freeze',
      pid: 106,
      policy,
      passWhileHeld: () => false
    })
    const seen: string[] = []
    child.stdout.on('data', (chunk: Buffer) =>
      seen.push(...chunk.toString().split('\n').filter(Boolean))
    )

    await child.start(0)
    relay.sink().line('relayData', 1, 'line-1')
    relay.sink().line('relayData', 2, 'line-2')
    child.stdout.pause()
    child.releaseOutput()
    await turns()

    // Start detach; final ack blocks while close() and kill() race against it.
    const detaching = child.detach(policy(), 50)
    await turns()
    expect(child.handedOff).toBe(true)

    await child.close()
    expect(child.kill()).toBe(false)
    child.stdout.resume()
    await turns()

    expect(seen).toEqual([])
    expect(closeCalls).toBe(0)

    releaseAck?.()
    await detaching
    expect(seen).toEqual([])
    expect(closeCalls).toBe(0)
  })

  it('sheds tail lines under backpressure during release and replays them via attach(pushedSeq) before parked exit', async () => {
    const spool: { seq: number; line: string }[] = []
    const attachFromSeqs: number[] = []
    const relay = fakeProviderRelayChannel({
      attach: async (_relayId, fromSeq) => {
        attachFromSeqs.push(fromSeq)
        if (attachFromSeqs.length === 1) {
          return EMPTY_RELAY_ATTACH
        }
        // Simulate a stale pre-takeover frame arriving before the new attach's replay starts.
        const last = spool.at(-1)
        if (last && last.seq > fromSeq) {
          relay.sink().line('relayData', last.seq, last.line)
        }
        for (const entry of spool) {
          if (entry.seq > fromSeq) {
            relay.sink().line('relayData', entry.seq, entry.line)
          }
        }
        return {
          ...EMPTY_RELAY_ATTACH,
          replayThroughSeq: spool.at(-1)?.seq ?? fromSeq,
          exit: { code: 0, signal: null }
        }
      }
    })

    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r-tail',
      pid: 107,
      policy,
      passWhileHeld: () => false,
      heldMaxChars: 256,
      heldMaxEntries: 4
    })

    const received: number[] = []
    const reader = createProviderRecordReader({
      stdout: child.stdout,
      onRecord: (record) => {
        const n = Number(jsonProperty(record, 'n'))
        received.push(n)
        if (n === 1) {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    const exits: { code: number | null; signal: NodeJS.Signals | null }[] = []
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      exits.push({ code, signal })
    })

    await child.start(0)
    await turns()
    const send = (seq: number) => {
      const line = JSON.stringify({ n: seq, pad: 'p'.repeat(40) })
      spool.push({ seq, line })
      relay.sink().line('relayData', seq, line)
    }

    // Hold initial 2 lines before release.
    send(1)
    send(2)
    child.releaseOutput()
    await turns()
    expect(received).toEqual([1])

    // While paused during release, push 10 more lines (exceeding heldMaxChars=256 / heldMaxEntries=4).
    for (let seq = 3; seq <= 12; seq += 1) {
      send(seq)
    }
    // Daemon exits while tail-overflowed.
    relay.sink().exit({ code: 0, signal: null })
    await turns()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects private output heldStats
    const internalChild = child as unknown as {
      output: { heldStats: { retainedChars: number; retainedEntries: number } | null }
    }
    const internalHeld = internalChild.output.heldStats
    expect(internalHeld).not.toBeNull()
    expect(internalHeld!.retainedChars).toBeLessThanOrEqual(256)
    expect(internalHeld!.retainedEntries).toBeLessThanOrEqual(4)
    // Parked exit must NOT fire before the shed tail is replayed.
    expect(exits).toEqual([])

    // Resume: drains buffered prefix, triggers attach(pushedSeq), replays shed tail, then emits exit.
    reader.resume()
    await new Promise((resolve) => child.once('close', resolve))

    expect(attachFromSeqs.length).toBeGreaterThanOrEqual(2)
    expect(attachFromSeqs[0]).toBe(0)
    expect(attachFromSeqs[1]).toBeGreaterThan(1)
    expect(attachFromSeqs[1]).toBeLessThan(12)
    for (let i = 1; i < attachFromSeqs.length; i += 1) {
      expect(attachFromSeqs[i]).toBeGreaterThan(attachFromSeqs[i - 1]!)
    }
    expect(received).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(exits).toEqual([{ code: 0, signal: null }])
  })

  it('settles a parked exit cleanly if the tail-overflow reattach fails because the relay is gone', async () => {
    let attaches = 0
    const relay = fakeProviderRelayChannel({
      attach: async () => {
        attaches += 1
        if (attaches === 1) {
          return EMPTY_RELAY_ATTACH
        }
        throw new Error('relay gone')
      }
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r-tail-fail',
      pid: 108,
      policy,
      passWhileHeld: () => false,
      heldMaxChars: 128,
      heldMaxEntries: 2
    })
    const received: number[] = []
    const reader = createProviderRecordReader({
      stdout: child.stdout,
      onRecord: (record) => {
        const n = Number(jsonProperty(record, 'n'))
        received.push(n)
        if (n === 1) {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })

    await child.start(0)
    await turns()
    for (let seq = 1; seq <= 2; seq += 1) {
      relay.sink().line('relayData', seq, JSON.stringify({ n: seq, pad: 'x'.repeat(30) }))
    }
    child.releaseOutput()
    await turns()
    for (let seq = 3; seq <= 8; seq += 1) {
      relay.sink().line('relayData', seq, JSON.stringify({ n: seq, pad: 'x'.repeat(30) }))
    }
    relay.sink().exit({ code: 0, signal: null })
    await turns()
    expect(child.exited).toBeNull()

    reader.resume()
    await new Promise((resolve) => child.once('close', resolve))
    expect(child.exited).toEqual({ code: 0, signal: null })
    expect(child.outcomeLost).toBe(true)
  })

  it('waits for delayed stream replay and preserves relayPending when attach reply beats stream frames on tail overflow', async () => {
    const spool: { seq: number; line: string }[] = []
    let attaches = 0
    const pendingReq = JSON.stringify({ id: 99, method: 'approve' })
    const relay = fakeProviderRelayChannel({
      attach: async (_relayId, fromSeq) => {
        attaches += 1
        if (attaches === 1) {
          return EMPTY_RELAY_ATTACH
        }
        // Control reply returns BEFORE the stream socket delivers the replay (and after a stale frame).
        const last = spool.at(-1)!
        relay.sink().line('relayData', last.seq, last.line)
        setImmediate(() => {
          relay.sink().line('relayPending', 99, pendingReq)
          for (const entry of spool) {
            if (entry.seq > fromSeq) {
              relay.sink().line('relayData', entry.seq, entry.line)
            }
          }
        })
        return {
          ...EMPTY_RELAY_ATTACH,
          replayThroughSeq: last.seq,
          pending: [99],
          exit: { code: 0, signal: null }
        }
      }
    })

    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r-delayed-replay',
      pid: 109,
      policy,
      passWhileHeld: () => false,
      heldMaxChars: 256,
      heldMaxEntries: 4
    })

    const received: string[] = []
    const reader = createProviderRecordReader({
      stdout: child.stdout,
      onRecord: (record) => {
        const n = jsonProperty(record, 'n')
        const id = jsonProperty(record, 'id')
        received.push(n !== undefined ? `n:${String(n)}` : `req:${String(id)}`)
        if (n === 1) {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })

    await child.start(0)
    await turns()
    const send = (seq: number) => {
      const line = JSON.stringify({ n: seq, pad: 'p'.repeat(40) })
      spool.push({ seq, line })
      relay.sink().line('relayData', seq, line)
    }
    send(1)
    send(2)
    child.releaseOutput()
    await turns()
    for (let seq = 3; seq <= 8; seq += 1) {
      send(seq)
    }
    relay.sink().exit({ code: 0, signal: null })
    await turns()

    reader.resume()
    await new Promise((resolve) => child.once('close', resolve))

    expect(received).toContain('req:99')
    expect(received.filter((item) => item.startsWith('n:'))).toEqual([
      'n:1',
      'n:2',
      'n:3',
      'n:4',
      'n:5',
      'n:6',
      'n:7',
      'n:8'
    ])
  })

  it('forwards an individually oversized record past heldMaxChars without looping reattach', async () => {
    const spool: { seq: number; line: string }[] = []
    const attachFromSeqs: number[] = []
    const relay = fakeProviderRelayChannel({
      attach: async (_relayId, fromSeq) => {
        attachFromSeqs.push(fromSeq)
        if (attachFromSeqs.length > 1) {
          for (const entry of spool) {
            if (entry.seq > fromSeq) {
              relay.sink().line('relayData', entry.seq, entry.line)
            }
          }
        }
        return { ...EMPTY_RELAY_ATTACH, replayThroughSeq: spool.at(-1)?.seq ?? 0 }
      }
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r-oversized',
      pid: 110,
      policy,
      passWhileHeld: () => false,
      heldMaxChars: 128,
      heldMaxEntries: 4
    })
    const received: number[] = []
    const reader = createProviderRecordReader({
      stdout: child.stdout,
      onRecord: (record) => {
        const n = Number(jsonProperty(record, 'n'))
        received.push(n)
        if (n === 1) {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    await child.start(0)
    await turns()
    const send = (seq: number, padLen: number) => {
      const line = JSON.stringify({ n: seq, pad: 'z'.repeat(padLen) })
      spool.push({ seq, line })
      relay.sink().line('relayData', seq, line)
    }
    send(1, 10)
    send(2, 10)
    child.releaseOutput()
    await turns()
    // Record 3 exceeds heldMaxChars (128) on its own.
    send(3, 300)
    send(4, 10)
    reader.resume()
    await turns()
    await turns()

    expect(attachFromSeqs).toEqual([0, 2, 3])
    expect(received).toEqual([1, 2, 3, 4])
  })

  it('triggers pending tail-overflow reattach once start() transitions from attaching to attached', async () => {
    let resolveFirstAttach!: (result: typeof EMPTY_RELAY_ATTACH) => void
    const spool: { seq: number; line: string }[] = []
    let attaches = 0
    const relay = fakeProviderRelayChannel({
      attach: async (_relayId, fromSeq) => {
        attaches += 1
        if (attaches === 1) {
          return new Promise((resolve) => {
            resolveFirstAttach = resolve
          })
        }
        for (const entry of spool) {
          if (entry.seq > fromSeq) {
            relay.sink().line('relayData', entry.seq, entry.line)
          }
        }
        return { ...EMPTY_RELAY_ATTACH, replayThroughSeq: spool.at(-1)?.seq ?? 0 }
      }
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r-attaching-overflow',
      pid: 111,
      policy,
      passWhileHeld: () => false,
      heldMaxChars: 128,
      heldMaxEntries: 2
    })
    const received: number[] = []
    const reader = createProviderRecordReader({
      stdout: child.stdout,
      onRecord: (record) => {
        const n = Number(jsonProperty(record, 'n'))
        received.push(n)
        if (n === 1) {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    const starting = child.start(0)
    await turns()
    const send = (seq: number) => {
      const line = JSON.stringify({ n: seq, pad: 'q'.repeat(30) })
      spool.push({ seq, line })
      relay.sink().line('relayData', seq, line)
    }
    send(1)
    send(2)
    // releaseOutput() starts while state is still 'attaching'.
    child.releaseOutput()
    await turns()
    for (let seq = 3; seq <= 6; seq += 1) {
      send(seq)
    }
    reader.resume()
    await turns()
    // Now initial attach resolves and transitions to 'attached', which must drain pendingTailReattach.
    resolveFirstAttach({ ...EMPTY_RELAY_ATTACH, replayThroughSeq: 6 })
    await starting
    await turns()
    await turns()

    expect(attaches).toBeGreaterThanOrEqual(2)
    expect(received).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('preserves valid tail-reattach replay when consecutive relayPending records coalesce before attach reply', async () => {
    const spool: { seq: number; line: string }[] = []
    let attaches = 0
    const req3 = JSON.stringify({ id: 30, method: 'approve-a', pad: 'p'.repeat(180) })
    const req4 = JSON.stringify({ id: 40, method: 'approve-b', pad: 'p'.repeat(180) })
    const relay = fakeProviderRelayChannel({
      attach: async (_relayId, fromSeq) => {
        attaches += 1
        if (attaches === 1) {
          return EMPTY_RELAY_ATTACH
        }
        // Stream frames arrive before the control reply: consecutive relayPending records coalesce.
        relay.sink().line('relayPending', 3, req3)
        relay.sink().line('relayPending', 4, req4)
        for (const entry of spool) {
          if (entry.seq > fromSeq) {
            relay.sink().line('relayData', entry.seq, entry.line)
          }
        }
        await new Promise((resolve) => setImmediate(resolve))
        return {
          ...EMPTY_RELAY_ATTACH,
          replayThroughSeq: spool.at(-1)?.seq ?? 0,
          pending: [3, 4],
          exit: { code: 0, signal: null }
        }
      }
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r-coalesced-pending-replay',
      pid: 112,
      policy,
      passWhileHeld: () => false,
      heldMaxChars: 256,
      heldMaxEntries: 10
    })
    const received: string[] = []
    const reader = createProviderRecordReader({
      stdout: child.stdout,
      onRecord: (record) => {
        const n = jsonProperty(record, 'n')
        const id = jsonProperty(record, 'id')
        received.push(n !== undefined ? `n:${String(n)}` : `req:${String(id)}`)
        if (n === 1) {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })

    await child.start(0)
    await turns()
    const send = (seq: number, line: string) => {
      spool.push({ seq, line })
      relay.sink().line('relayData', seq, line)
    }
    send(1, JSON.stringify({ n: 1, pad: 'a'.repeat(100) }))
    send(2, JSON.stringify({ n: 2, pad: 'a'.repeat(100) }))
    child.releaseOutput()
    await turns()
    send(3, req3)
    send(4, req4)
    send(5, JSON.stringify({ n: 5, pad: 'a'.repeat(20) }))
    send(6, JSON.stringify({ n: 6, pad: 'a'.repeat(20) }))
    relay.sink().exit({ code: 0, signal: null })
    await turns()
    expect(child.exited).toBeNull()

    reader.resume()
    await new Promise((resolve) => child.once('close', resolve))

    expect(attaches).toBe(2)
    expect(child.outcomeLost).toBeUndefined()
    expect(child.exited).toEqual({ code: 0, signal: null })
    expect(received).toEqual(['n:1', 'n:2', 'req:30', 'req:40', 'n:5', 'n:6'])
  })

  it('admits an oversized first spool record after a relayPending preamble without outcomeLost', async () => {
    const spool: { seq: number; line: string }[] = []
    const attachFromSeqs: number[] = []
    const pendingReq = JSON.stringify({ id: 99, method: 'approve' })
    const relay = fakeProviderRelayChannel({
      attach: async (_relayId, fromSeq) => {
        attachFromSeqs.push(fromSeq)
        if (attachFromSeqs.length > 1) {
          relay.sink().line('relayPending', 99, pendingReq)
          for (const entry of spool) {
            if (entry.seq > fromSeq) {
              relay.sink().line('relayData', entry.seq, entry.line)
            }
          }
        }
        return {
          ...EMPTY_RELAY_ATTACH,
          replayThroughSeq: spool.at(-1)?.seq ?? 0,
          pending: attachFromSeqs.length > 1 ? [99] : [],
          exit: attachFromSeqs.length > 1 ? { code: 0, signal: null } : null
        }
      }
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r-pending-oversized',
      pid: 113,
      policy,
      passWhileHeld: () => false,
      heldMaxChars: 128,
      heldMaxEntries: 4
    })
    const received: string[] = []
    const reader = createProviderRecordReader({
      stdout: child.stdout,
      onRecord: (record) => {
        const n = jsonProperty(record, 'n')
        const id = jsonProperty(record, 'id')
        received.push(n !== undefined ? `n:${String(n)}` : `req:${String(id)}`)
        if (n === 1) {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })

    await child.start(0)
    await turns()
    const send = (seq: number, padLen: number) => {
      const line = JSON.stringify({ n: seq, pad: 'z'.repeat(padLen) })
      spool.push({ seq, line })
      relay.sink().line('relayData', seq, line)
    }
    send(1, 10)
    send(2, 10)
    child.releaseOutput()
    await turns()
    send(3, 300)
    send(4, 10)
    relay.sink().exit({ code: 0, signal: null })
    await turns()
    expect(child.exited).toBeNull()

    reader.resume()
    await new Promise((resolve) => child.once('close', resolve))

    expect(attachFromSeqs).toEqual([0, 2, 3])
    expect(child.outcomeLost).toBeUndefined()
    expect(child.exited).toEqual({ code: 0, signal: null })
    expect(received).toEqual(['n:1', 'n:2', 'req:99', 'n:3', 'n:4'])
  })
})
