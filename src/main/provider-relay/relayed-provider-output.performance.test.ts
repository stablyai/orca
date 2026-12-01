// Backpressure and cancellation contract (PR #53826): pausing or stopping a held replay mid-release
// bounds subsequent stdout pushes, buffered stream bytes, and retained held characters independently
// of total replay length at N and 10N, while resuming preserves exact ordering and unread durability.
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import { createProviderRecordReader } from '../provider-process/provider-record-reader'
import {
  CODEX_RELAY_CONTINUATION_RETIRED,
  CODEX_RELAY_ITEM_CONTINUATION,
  codexRelayContinuedItemId
} from '../codex/app-server/codex-relay-item-continuation'
import { RelayedProviderContinuation } from './relayed-provider-continuation'
import { RelayedProviderOutput } from './relayed-provider-output'

const settle = () => vi.advanceTimersByTimeAsync(1)

async function settlePromise<T>(promise: Promise<T>): Promise<T> {
  let done = false
  const tracked = promise.finally(() => {
    done = true
  })
  for (let i = 0; !done && i < 500; i += 1) {
    await settle()
  }
  return tracked
}

async function drainTurns(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await settle()
  }
}

describe('relayed provider output replay pump performance contract', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })
  it('bounds pushes and retained stream bytes when paused mid-replay at N and 10N', async () => {
    const pad = 'p'.repeat(512)
    const results: { pushesWhilePaused: number; bufferedWhilePaused: number }[] = []

    for (const total of [300, 3_000]) {
      const stdout = new Readable({ read() {} })
      const pushSpy = vi.spyOn(stdout, 'push')
      const acks: number[] = []
      const output = new RelayedProviderOutput({
        stdout,
        passWhileHeld: () => false,
        ack: async (seq) => {
          acks.push(seq)
        }
      })
      const taken: number[] = []
      const reader = createProviderRecordReader({
        stdout: Object.assign(stdout, { relayRecords: output.recordTaking }),
        onRecord: (record) => {
          const n = Number(jsonProperty(record, 'n'))
          taken.push(n)
          if (n === 1) {
            reader.pause()
          }
        },
        onRejected: () => {},
        onFatal: () => {}
      })
      await settle()
      output.restartAt(0)
      for (let n = 1; n <= total; n += 1) {
        output.line('relayData', n, JSON.stringify({ n, pad }))
      }
      const released = output.release()
      await drainTurns()

      results.push({
        pushesWhilePaused: pushSpy.mock.calls.length,
        bufferedWhilePaused: stdout.readableLength
      })
      expect(taken).toEqual([1])
      await settlePromise(output.settle())
      expect(acks).toEqual([1])

      reader.resume()
      await settlePromise(released)
      await settle()
      expect(taken).toHaveLength(total)
      expect(taken[0]).toBe(1)
      expect(taken[total - 1]).toBe(total)
      expect(taken.every((n, index) => n === index + 1)).toBe(true)
      await settlePromise(output.settle())
      expect(acks).toEqual([1, total])
    }

    // Subsequent pushes and buffered bytes while paused are O(1) independent of N vs 10N.
    expect(results[0]).toEqual({ pushesWhilePaused: 1, bufferedWhilePaused: 0 })
    expect(results[1]).toEqual({ pushesWhilePaused: 1, bufferedWhilePaused: 0 })
  })

  it('performs zero pushes after stop() or stdout.destroy() mid-replay at N and 10N', async () => {
    const pad = 's'.repeat(1_024)

    for (const mode of ['stop', 'destroy'] as const) {
      const afterStopCounts: number[] = []
      for (const total of [300, 3_000]) {
        const stdout = new Readable({ read() {} })
        const pushSpy = vi.spyOn(stdout, 'push')
        stdout.on('data', () => {})
        const output = new RelayedProviderOutput({
          stdout,
          passWhileHeld: () => false,
          ack: async () => {}
        })
        await settle()
        output.restartAt(0)
        for (let seq = 1; seq <= total; seq += 1) {
          output.line('relayData', seq, `${seq}:${pad}`)
        }
        const released = output.release()
        const pushedBeforeStop = pushSpy.mock.calls.length
        expect(pushedBeforeStop).toBeGreaterThan(0)
        expect(pushedBeforeStop).toBeLessThan(total)

        if (mode === 'stop') {
          output.stop()
        } else {
          stdout.destroy()
        }
        await released
        await drainTurns()
        afterStopCounts.push(pushSpy.mock.calls.length - pushedBeforeStop)
      }
      expect(afterStopCounts).toEqual([0, 0])
    }
  })

  it('bounds retained held characters under backpressure when live output arrives at N and 10N', async () => {
    const cap = 4_096
    const pad = 'h'.repeat(256)
    const retainedAtScale: number[] = []

    for (const incoming of [100, 1_000]) {
      const stdout = new Readable({ read() {} })
      const output = new RelayedProviderOutput({
        stdout,
        passWhileHeld: () => false,
        heldMaxChars: cap,
        ack: async () => {}
      })
      const reader = createProviderRecordReader({
        stdout: Object.assign(stdout, { relayRecords: output.recordTaking }),
        onRecord: () => {
          reader.pause()
        },
        onRejected: () => {},
        onFatal: () => {}
      })
      await settle()
      output.restartAt(0)
      output.line('relayData', 1, JSON.stringify({ n: 1 }))
      output.line('relayData', 2, JSON.stringify({ n: 2 }))
      const released = output.release()
      await settle()

      for (let seq = 3; seq <= incoming + 2; seq += 1) {
        output.line('relayData', seq, JSON.stringify({ n: seq, pad }))
      }
      retainedAtScale.push(output.heldChars())
      expect(output.heldChars()).toBeLessThanOrEqual(cap)

      output.stop()
      await released
    }

    expect(retainedAtScale[0]).toBeLessThanOrEqual(cap)
    expect(retainedAtScale[1]).toBeLessThanOrEqual(cap)
  })

  it('plateaus retained entries for 10,000 and 100,000 blank records while paused and preserves ordering and acks on resume', async () => {
    const retainedEntriesAtScale: number[] = []

    for (const blanks of [10_000, 100_000]) {
      const stdout = new Readable({ read() {} })
      const acks: number[] = []
      const output = new RelayedProviderOutput({
        stdout,
        passWhileHeld: () => false,
        ack: async (seq) => {
          acks.push(seq)
        }
      })
      const taken: number[] = []
      const reader = createProviderRecordReader({
        stdout: Object.assign(stdout, { relayRecords: output.recordTaking }),
        onRecord: (record) => {
          const n = Number(jsonProperty(record, 'n'))
          taken.push(n)
          if (n === 1) {
            reader.pause()
          }
        },
        onRejected: () => {},
        onFatal: () => {}
      })
      await settle()
      output.restartAt(0)
      output.line('relayData', 1, JSON.stringify({ n: 1 }))
      output.line('relayData', 2, JSON.stringify({ n: 2 }))
      const released = output.release()
      await settle()
      expect(taken).toEqual([1])

      for (let seq = 3; seq <= blanks + 2; seq += 1) {
        output.line('relayData', seq, '')
      }
      const tailSeq = blanks + 3
      output.line('relayData', tailSeq, JSON.stringify({ n: tailSeq }))
      retainedEntriesAtScale.push(output.heldEntries())
      expect(output.heldEntries()).toBeLessThanOrEqual(3)

      reader.resume()
      await settlePromise(released)
      await settle()
      expect(taken).toEqual([1, 2, tailSeq])
      await settlePromise(output.settle())
      expect(acks.at(-1)).toBe(tailSeq)
    }

    // Retained entries plateau identically at 10,000 and 100,000 blank records.
    expect(retainedEntriesAtScale[0]).toBe(retainedEntriesAtScale[1])
    expect(retainedEntriesAtScale[1]).toBeLessThanOrEqual(3)
  })

  it('bounds continuation mappings across 100 and 1,000 pause/cut/resume cycles with dropped completions while retiring active rows cleanly', async () => {
    const retainedAtScale: number[] = []
    const delta = (itemId: string, seq: number) =>
      JSON.stringify({
        method: 'item/agentMessage/delta',
        params: { threadId: 't1', itemId, delta: `${seq}:${'d'.repeat(160)}` }
      })
    const started = (itemId: string) =>
      JSON.stringify({
        method: 'item/started',
        params: { threadId: 't1', item: { id: itemId, type: 'agentMessage', status: 'inProgress' } }
      })
    const completed = (itemId: string) =>
      JSON.stringify({
        method: 'item/completed',
        params: {
          threadId: 't1',
          item: { id: itemId, type: 'agentMessage', status: 'completed', text: 'done' }
        }
      })

    for (const cycles of [100, 1_000]) {
      const stdout = new Readable({ read() {} })
      const output = new RelayedProviderOutput({
        stdout,
        passWhileHeld: () => false,
        heldMaxChars: 1_024,
        ack: async () => {},
        onHeldCut: (through, dropped) => {
          const create = () =>
            new RelayedProviderContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r', through, through)
          output.extendContinuation(create, through, dropped)
        }
      })
      const activeContinuations = new Set<string>()
      const retiredItems = new Set<string>()
      let pauseOnNextContinuation = false
      const reader = createProviderRecordReader({
        stdout: Object.assign(stdout, { relayRecords: output.recordTaking }),
        onRecord: (record) => {
          const method = jsonProperty(record, 'method')
          const params = jsonProperty(record, 'params')
          const itemId = jsonProperty(params, 'itemId')
          const nestedId = jsonProperty(jsonProperty(params, 'item'), 'id')
          const id =
            typeof itemId === 'string' ? itemId : typeof nestedId === 'string' ? nestedId : null
          if (method === CODEX_RELAY_CONTINUATION_RETIRED && id) {
            activeContinuations.delete(id)
            const continued = codexRelayContinuedItemId(id)
            if (continued !== null) {
              retiredItems.add(continued)
            }
            return
          }
          if (id && codexRelayContinuedItemId(id) !== null) {
            activeContinuations.add(id)
            if (pauseOnNextContinuation) {
              pauseOnNextContinuation = false
              reader.pause()
            }
          }
        },
        onRejected: () => {},
        onFatal: () => {}
      })
      await settle()
      output.restartAt(0)

      let seq = 1
      // Open a long-lived item and force an initial cut so it stays active across all cycles.
      output.line('relayData', seq++, started('active'))
      for (let i = 0; i < 8; i += 1) {
        output.line('relayData', seq++, delta('active', seq))
      }
      pauseOnNextContinuation = true
      const released = output.release()
      await settle()
      expect(activeContinuations.size).toBe(1)

      let previousItem: string | null = null
      for (let cycle = 1; cycle <= cycles; cycle += 1) {
        const currentItem = `m-${cycle}`
        if (previousItem !== null) {
          output.line('relayData', seq++, completed(previousItem))
        }
        output.line('relayData', seq++, started(currentItem))
        for (let i = 0; i < 8; i += 1) {
          output.line('relayData', seq++, delta(currentItem, seq))
        }
        pauseOnNextContinuation = true
        reader.resume()
        await settle()
        previousItem = currentItem
      }

      retainedAtScale.push(output.continuationMappings())
      expect(output.continuationMappings()).toBeLessThanOrEqual(2)

      // Complete both the long-lived active item and the last cycle's item; both retire cleanly.
      if (previousItem !== null) {
        output.line('relayData', seq++, completed(previousItem))
      }
      output.line('relayData', seq++, completed('active'))
      reader.resume()
      await settlePromise(released)
      await settle()
      expect(retiredItems.has('active')).toBe(true)
      expect(previousItem !== null && retiredItems.has(previousItem)).toBe(true)
      expect(output.continuationMappings()).toBe(0)
    }

    // Retained mappings plateau at O(active continuations) identically at N and 10N.
    expect(retainedAtScale[0]).toBeLessThanOrEqual(2)
    expect(retainedAtScale[1]).toBeLessThanOrEqual(2)
    expect(retainedAtScale[0]).toBe(retainedAtScale[1])
  })

  it('bounds all continuation collections across 100 and 1,000 cut/resume cycles with delivered completions while preserving live starts, ordering, and unread acks', async () => {
    type Sizes = ReturnType<RelayedProviderOutput['continuationCollectionSizes']>
    const retainedAtScale: Sizes[] = []
    const delta = (itemId: string, seq: number, padLen = 160) =>
      JSON.stringify({
        method: 'item/agentMessage/delta',
        params: { threadId: 't1', itemId, delta: `${seq}:${'d'.repeat(padLen)}` }
      })
    const started = (itemId: string) =>
      JSON.stringify({
        method: 'item/started',
        params: { threadId: 't1', item: { id: itemId, type: 'agentMessage', status: 'inProgress' } }
      })
    const completed = (itemId: string) =>
      JSON.stringify({
        method: 'item/completed',
        params: {
          threadId: 't1',
          item: { id: itemId, type: 'agentMessage', status: 'completed', text: 'done' }
        }
      })

    for (const cycles of [100, 1_000]) {
      const stdout = new Readable({ read() {} })
      const acks: number[] = []
      const output = new RelayedProviderOutput({
        stdout,
        passWhileHeld: () => false,
        heldMaxChars: 1_024,
        ack: async (seq) => {
          acks.push(seq)
        },
        onHeldCut: (through, dropped) => {
          const create = () =>
            new RelayedProviderContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r', through, through)
          output.extendContinuation(create, through, dropped)
        }
      })

      const retiredOrder: string[] = []
      const liveDeltaIds: string[] = []
      let pauseAfterCompletedItem: string | null = null
      let pauseOnLiveStart = false
      const reader = createProviderRecordReader({
        stdout: Object.assign(stdout, { relayRecords: output.recordTaking }),
        onRecord: (record) => {
          const method = jsonProperty(record, 'method')
          const params = jsonProperty(record, 'params')
          const itemId = jsonProperty(params, 'itemId')
          const nestedId = jsonProperty(jsonProperty(params, 'item'), 'id')
          const id =
            typeof itemId === 'string' ? itemId : typeof nestedId === 'string' ? nestedId : null
          if (method === 'item/agentMessage/delta' && id === 'live') {
            liveDeltaIds.push(id)
          }
          if (method === CODEX_RELAY_CONTINUATION_RETIRED && id) {
            const continued = codexRelayContinuedItemId(id)
            if (continued !== null) {
              retiredOrder.push(continued)
            }
            return
          }
          if (method === 'item/completed' && id && id === pauseAfterCompletedItem) {
            pauseAfterCompletedItem = null
            reader.pause()
            return
          }
          if (pauseOnLiveStart && method === 'item/started' && id === 'live') {
            pauseOnLiveStart = false
            reader.pause()
          }
        },
        onRejected: () => {},
        onFatal: () => {}
      })
      await settle()
      output.restartAt(0)

      let seq = 1
      // Open `active` and force an initial cut so it stays moved across all cycles.
      output.line('relayData', seq++, started('active'))
      for (let i = 0; i < 8; i += 1) {
        output.line('relayData', seq++, delta('active', seq))
      }
      // Deliver `live`'s start before pausing so `live` remains a genuinely live started item.
      output.line('relayData', seq++, started('live'))
      // Keep one trailing entry in `held` so pausing after `started('live')` keeps held replay active.
      output.line('relayData', seq++, delta('active', seq, 8))
      pauseOnLiveStart = true
      const released = output.release()
      await settle()
      expect(output.holding).toBe(true)
      expect(output.continuationCollectionSizes()).toEqual({
        moved: 1,
        started: 1,
        whole: 0,
        continuedInPlace: 0,
        endedMoved: 0
      })

      for (let cycle = 1; cycle <= cycles; cycle += 1) {
        const currentItem = `m-${cycle}`
        // Discard `currentItem`'s start via cap cut while paused, then deliver its remaining delta + completion.
        output.line('relayData', seq++, started(currentItem))
        for (let i = 0; i < 6; i += 1) {
          output.line('relayData', seq++, delta(currentItem, seq))
        }
        output.line('relayData', seq++, completed(currentItem))
        // Keep one trailing entry buffered so pausing after `completed(currentItem)` keeps `held` active.
        output.line('relayData', seq++, delta('active', seq, 8))
        pauseAfterCompletedItem = currentItem
        reader.resume()
        await settle()
      }

      // Check unread ack boundary while paused (an extra unread delta must not be acked).
      const unreadSeq = seq
      output.line('relayData', seq++, delta('live', unreadSeq, 8))
      await settlePromise(output.settle())
      expect(output.holding).toBe(true)
      expect(acks.every((acked) => acked < unreadSeq)).toBe(true)

      const sizes = output.continuationCollectionSizes()
      retainedAtScale.push(sizes)
      expect(sizes).toEqual({
        moved: 1,
        started: 1,
        whole: 0,
        continuedInPlace: 0,
        endedMoved: 1
      })

      // Complete `live` and `active`; verify live kept its original row identity and everything retires.
      output.line('relayData', seq++, completed('live'))
      output.line('relayData', seq++, completed('active'))
      const finalSeq = seq - 1
      reader.resume()
      await settlePromise(released)
      await settle()
      await settlePromise(output.settle())

      expect(liveDeltaIds).toEqual(['live'])
      expect(retiredOrder).toHaveLength(cycles + 1)
      expect(retiredOrder[0]).toBe('m-1')
      expect(retiredOrder[cycles - 1]).toBe(`m-${cycles}`)
      expect(retiredOrder[cycles]).toBe('active')
      expect(output.continuationCollectionSizes()).toEqual({
        moved: 0,
        started: 0,
        whole: 0,
        continuedInPlace: 0,
        endedMoved: 0
      })
      expect(acks.at(-1)).toBe(finalSeq)
    }

    // All continuation collections plateau identically at 100 and 1,000 cycles.
    expect(retainedAtScale[0]).toEqual(retainedAtScale[1])
  })

  it('retains zero held entries and characters after stop() or stdout.destroy() at 100 and 1,000 records while leaving unread unacked', async () => {
    const pad = 'c'.repeat(1_024)

    for (const mode of ['stop', 'destroy'] as const) {
      for (const total of [100, 1_000]) {
        const stdout = new Readable({ read() {} })
        const acks: number[] = []
        const output = new RelayedProviderOutput({
          stdout,
          passWhileHeld: () => false,
          ack: async (seq) => {
            acks.push(seq)
          }
        })
        const taken: number[] = []
        const reader = createProviderRecordReader({
          stdout: Object.assign(stdout, { relayRecords: output.recordTaking }),
          onRecord: (record) => {
            const n = Number(jsonProperty(record, 'n'))
            taken.push(n)
            if (n === 1) {
              reader.pause()
            }
          },
          onRejected: () => {},
          onFatal: () => {}
        })
        await settle()
        output.restartAt(0)
        for (let n = 1; n <= total; n += 1) {
          output.line('relayData', n, JSON.stringify({ n, pad }))
        }
        const released = output.release()
        await settle()
        expect(taken).toEqual([1])
        expect(output.heldEntries()).toBe(total - 1)
        expect(output.heldChars()).toBeGreaterThan(0)

        if (mode === 'stop') {
          output.stop()
        } else {
          stdout.destroy()
        }
        await settlePromise(released)
        await settlePromise(output.settle())
        expect(output.heldEntries()).toBe(0)
        expect(output.heldChars()).toBe(0)
        expect(acks.every((seq) => seq <= 1)).toBe(true)
      }
    }
  })
})
