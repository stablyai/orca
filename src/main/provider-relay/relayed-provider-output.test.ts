import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { RelayedProviderOutput } from './relayed-provider-output'
import { cutHeldOutput, RelayedProviderHeldOutput } from './relayed-provider-held-output'
import { attachContinuation, RelayedProviderContinuation } from './relayed-provider-continuation'
import {
  CODEX_RELAY_ITEM_CONTINUATION,
  codexRelayContinuedItemId
} from '../codex/app-server/codex-relay-item-continuation'
import { EMPTY_RELAY_ATTACH } from './fake-provider-relay-channel.test-fixture'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import { createProviderRecordReader } from '../provider-process/provider-record-reader'

function rig(passWhileHeld?: (line: string) => boolean) {
  const stdout = new Readable({ read() {} })
  const seen: string[] = []
  stdout.on('data', (chunk: Buffer) => seen.push(...chunk.toString().split('\n').filter(Boolean)))
  const acks: number[] = []
  // Each barrier waits until the test says the journal has written what was handed on.
  const waiting: (() => void)[] = []
  // Streamed text the journal holds only in memory; a forced barrier saves it.
  const journal = { liveText: false }
  const durable = vi.fn(
    (force: boolean) =>
      new Promise<boolean>((resolve) =>
        waiting.push(() => {
          journal.liveText &&= !force
          resolve(!journal.liveText)
        })
      )
  )
  const output = new RelayedProviderOutput({
    stdout,
    durable,
    ack: async (seq) => {
      acks.push(seq)
    },
    ...(passWhileHeld ? { passWhileHeld } : {})
  })
  const releaseDurable = async () => {
    for (let turn = 0; turn < 5; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve))
      waiting.splice(0).forEach((resolve) => resolve())
    }
  }
  return { output, seen, acks, durable, releaseDurable, journal }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('relayed provider output', () => {
  it('an app killed mid-replay resumes from its last ack with no gap and no repeat of held requests', async () => {
    const first = rig()
    first.output.restartAt(0)
    first.output.line('relayPending', 2, 'ask')
    for (const seq of [1, 2, 3, 4]) {
      first.output.line('relayData', seq, `line-${seq}`)
    }
    const settling = first.output.settle()
    await settle()
    // Nothing is acked until the journal holds what was handed on.
    expect(first.acks).toEqual([])
    await first.releaseDurable()
    await settling
    expect(first.acks).toEqual([4])
    // The request was handed on once even though the spool carries it too.
    expect(first.seen).toEqual(['ask', 'line-1', 'line-3', 'line-4'])

    // The next launch attaches from the ack; the daemon replays what came after it.
    const second = rig()
    expect(second.output.restartAt(4)).toBe(4)
    for (const seq of [3, 4, 5, 6]) {
      second.output.line('relayData', seq, `line-${seq}`)
    }
    await settle()
    expect(second.seen).toEqual(['line-5', 'line-6'])
  })

  it('a held reattach lets answers through but never acks past lines it still holds', async () => {
    const { output, seen, acks, releaseDurable } = rig((line) => line.startsWith('answer'))
    output.restartAt(10)
    output.line('relayData', 11, 'event-11')
    output.line('relayData', 12, 'answer-12')
    const early = output.settle()
    await releaseDurable()
    await early
    expect(seen).toEqual(['answer-12'])
    expect(acks).toEqual([])

    output.release()
    const late = output.settle()
    await releaseDurable()
    await late
    expect(seen).toEqual(['answer-12', 'event-11'])
    expect(acks).toEqual([12])
  })

  it("answers the daemon's ask while a replay is held by keeping it, never letting it go unsaved", async () => {
    const acks: string[] = []
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      durable: async () => true,
      passWhileHeld: () => false,
      ack: async (seq, keepFrom, flags) => {
        acks.push(
          `${seq}${keepFrom === undefined ? '' : ` keep ${keepFrom}`}${flags?.cut ? ' cut' : ''}`
        )
      }
    })
    output.restartAt(10)
    output.line('relayData', 11, 'event-11')
    output.line('relayData', 12, 'event-12')
    // Nothing is taken while held, so an ordinary ack has nothing to say.
    await output.settle()
    expect(acks).toEqual([])
    // The daemon's ask (its memory cap): received, but kept for a later attach.
    await output.settle(true)
    expect(acks).toEqual(['12 keep 11'])
    // Unsaved held lines are never let go: another ask keeps them still, and the daemon spools them.
    await output.settle(true)
    expect(acks).toEqual(['12 keep 11'])
    // Once handed on, an ask while keeping (the file cap) lets them go, said as a cut.
    await output.release()
    await output.settle(true)
    expect(acks).toEqual(['12 keep 11', '12 cut'])
  })

  it("keeps saving until its acks reach the daemon's ask, so a short first answer never stalls the agent", async () => {
    const { output, acks, releaseDurable, journal } = rig()
    output.restartAt(0)
    output.line('relayData', 1, 'one')
    output.line('relayData', 2, 'two')
    // The daemon asked through 4; lines 3 and 4 are still on their way.
    journal.liveText = true
    const first = output.settle(true, 4)
    await releaseDurable()
    await first
    expect(acks).toEqual([2])
    // A command keeps streaming unsaved text: an ordinary ack would wait, and the daemon won't ask again.
    output.line('relayData', 3, 'three')
    output.line('relayData', 4, 'four')
    journal.liveText = true
    const next = output.settle()
    await releaseDurable()
    await next
    expect(acks).toEqual([2, 4])
    // Past the ask, ordinary acks wait for the text again.
    output.line('relayData', 5, 'five')
    journal.liveText = true
    const later = output.settle()
    await releaseDurable()
    await later
    expect(acks).toEqual([2, 4])
  })

  it('learns from the ack reply when the daemon let a held replay go at its file cap', async () => {
    const acks: string[] = []
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      durable: async () => true,
      passWhileHeld: () => false,
      ack: async (seq, keepFrom, flags) => {
        acks.push(`${seq} keep ${keepFrom}${flags?.held ? ' held' : ''}`)
        // The daemon's file cap released everything it was asked to keep.
        return { ackedThrough: seq }
      }
    })
    output.restartAt(10)
    output.line('relayData', 11, 'event-11')
    output.line('relayData', 12, 'event-12')
    await output.settle(true)
    output.line('relayData', 13, 'event-13')
    // Kept from the first line still kept, never from below what the daemon already released.
    await output.settle(true)
    expect(acks).toEqual(['12 keep 11 held', '13 keep 13 held'])
    // Handed on and taken, with nothing left to keep: the plain ack still reaches the daemon.
    await output.release()
    await output.settle()
    expect(acks).toEqual(['12 keep 11 held', '13 keep 13 held', '13 keep undefined'])
  })

  it('saves streamed text before the last ack of a hand-off, so it covers every line handed on', async () => {
    const { output, acks, releaseDurable, journal } = rig()
    output.restartAt(0)
    output.line('relayData', 1, 'one')
    output.line('relayData', 2, 'two')
    // A streamed message is still unsaved: an ordinary ack would wait for it.
    journal.liveText = true
    const flushed = output.flush()
    await releaseDurable()
    await flushed
    expect(acks).toEqual([2])
  })

  it('keeps a cut the ack floor reported until an ack carrying it succeeds', async () => {
    const sent: string[] = []
    let fail = true
    let cutOnce = true
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      durable: async () => true,
      ackFloor: {
        observe: () => {},
        floor: () => 2,
        tookCut: () => {
          const took = cutOnce
          cutOnce = false
          return took
        }
      },
      ack: async (seq, keepFrom, flags) => {
        sent.push(`${seq} keep ${keepFrom}${flags?.cut ? ' cut' : ''}`)
        if (fail) {
          fail = false
          throw new Error('daemon busy')
        }
      }
    })
    output.restartAt(0)
    output.line('relayData', 1, 'one')
    output.line('relayData', 2, 'two')
    await output.settle()
    output.line('relayData', 3, 'three')
    await output.settle()
    expect(sent).toEqual(['2 keep 2 cut', '3 keep 2 cut'])
  })

  it('never acks a line whose streamed text is only in memory, unless the ask saved it first', async () => {
    const { output, acks, releaseDurable, journal } = rig()
    output.restartAt(0)
    output.line('relayData', 1, 'delta-1')
    journal.liveText = true
    const routine = output.settle()
    await releaseDurable()
    await routine
    // A crash now replays delta-1, so its text is never lost.
    expect(acks).toEqual([])
    const asked = output.settle(true)
    await releaseDurable()
    await asked
    expect(acks).toEqual([1])
  })

  it('acks only the records a paused reader took, so a crash replays the rest', async () => {
    const stdout = new Readable({ read() {} })
    const acks: number[] = []
    const output = new RelayedProviderOutput({
      stdout,
      ack: async (seq) => {
        acks.push(seq)
      }
    })
    const taken: number[] = []
    // The journal's drain pauses the reader after its first record.
    const reader = createProviderRecordReader({
      stdout: Object.assign(stdout, { relayRecords: output.recordTaking }),
      onRecord: (record) => {
        taken.push(Number(jsonProperty(record, 'n')))
        if (taken.length === 1) {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    output.restartAt(0)
    for (const n of [1, 2, 3]) {
      output.line('relayData', n, JSON.stringify({ n }))
    }
    await settle()
    await output.settle()
    expect(taken).toEqual([1])
    expect(acks).toEqual([1])
    reader.resume()
    await settle()
    await output.settle()
    expect(taken).toEqual([1, 2, 3])
    expect(acks).toEqual([1, 3])
  })

  it('hands a large held replay on in order, with lines that came during it after it', async () => {
    const { output, seen } = rig(() => false)
    output.restartAt(0)
    for (let seq = 1; seq <= 50_000; seq += 1) {
      output.line('relayData', seq, `line-${seq}`)
    }
    const released = output.release()
    // Lines that come during the replay queue behind it.
    output.line('relayData', 50_001, 'line-50001')
    await released
    await settle()
    expect(output.holding).toBe(false)
    expect(seen).toHaveLength(50_001)
    expect(seen.every((line, index) => line === `line-${index + 1}`)).toBe(true)
  })

  it("names a cut's items on each try, so a retry after a failed ack never carries a stale cut's keys", async () => {
    let open = ['a']
    let cuts = 1
    const sent: (string[] | undefined)[] = []
    let fail = true
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      durable: async () => true,
      ackFloor: {
        observe: () => {},
        floor: () => null,
        tookCut: () => cuts-- > 0,
        cutKeys: () => open
      },
      ack: async (_seq, _keepFrom, flags) => {
        sent.push(flags?.cutKeys)
        if (fail) {
          throw new Error('daemon away')
        }
      }
    })
    output.restartAt(0)
    output.line('relayData', 1, 'line-1')
    await output.settle()
    // The cut is still owed; by the retry the floor names a different item.
    open = ['b']
    fail = false
    output.line('relayData', 2, 'line-2')
    await output.settle()
    expect(sent).toEqual([['a'], ['b']])
  })

  it('records a span the daemon released while nothing was split as a cut naming nothing, even with no line after it', async () => {
    const sent: string[] = []
    let released = false
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      durable: async () => true,
      ackFloor: {
        observe: () => {},
        // A call open from line 1 holds the floor; no message is split.
        floor: () => 1,
        tookCut: () => false,
        cutKeys: () => []
      },
      ack: async (seq, keepFrom, flags) => {
        sent.push(
          `${seq} keep ${keepFrom}${flags?.cut ? ` cut ${JSON.stringify(flags.cutKeys)}` : ''}`
        )
        // The daemon's memory cap let the kept span go once.
        const reply = released ? {} : { ackedThrough: seq }
        released = true
        return reply
      }
    })
    output.restartAt(0)
    output.line('relayData', 1, 'line-1')
    output.line('relayData', 2, 'line-2')
    await output.settle()
    // Without it, every later attach would see the release unnamed and guess.
    await output.flush()
    expect(sent).toEqual(['2 keep 1', '2 keep undefined cut []'])
  })

  it('records a release the daemon made on an append, learned from a plain ack, as a cut', async () => {
    const sent: string[] = []
    let truncated = 0
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      durable: async () => true,
      ackFloor: { observe: () => {}, floor: () => null, tookCut: () => false, cutKeys: () => [] },
      ack: async (seq, keepFrom, flags) => {
        sent.push(
          `${seq} keep ${keepFrom}${flags?.cut ? ` cut ${JSON.stringify(flags.cutKeys)}` : ''}`
        )
        return { ackedThrough: seq, truncatedThrough: truncated }
      }
    })
    output.restartAt(0)
    output.line('relayData', 1, 'line-1')
    // The spool's memory cap let lines go through 1 as line 2 arrived, after the call ended.
    truncated = 1
    output.line('relayData', 2, 'line-2')
    await output.settle()
    await output.flush()
    expect(sent).toEqual(['2 keep undefined', '2 keep undefined cut []'])
  })

  it("records a release the hand-off's last ack learned of before the hand-off stops acks", async () => {
    const sent: string[] = []
    let truncated = 0
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      durable: async () => true,
      ackFloor: { observe: () => {}, floor: () => null, tookCut: () => false, cutKeys: () => [] },
      ack: async (seq, _keepFrom, flags) => {
        sent.push(`${seq}${flags?.cut ? ` cut ${JSON.stringify(flags.cutKeys)}` : ''}`)
        return { ackedThrough: seq, truncatedThrough: truncated }
      }
    })
    output.restartAt(0)
    output.line('relayData', 1, 'line-1')
    // The spool let line 1 go on an append just before the quit.
    truncated = 1
    await output.flush()
    output.stop()
    expect(sent).toEqual(['1', '1 cut []'])
  })

  it('keeps unsaved streamed text spooled, never let go at the daemon memory cap', async () => {
    const acks: unknown[][] = []
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      durable: async () => false,
      ackFloor: { observe: () => {}, floor: () => 2 },
      ack: async (...args) => {
        acks.push(args)
      }
    })
    output.restartAt(0)
    for (const seq of [1, 2, 3]) {
      output.line('relayData', seq, `line-${seq}`)
    }
    await output.settle(true, 3)
    expect(acks).toEqual([[3, 2, { held: true }]])
  })

  it('asks a held request again after a reconnect drops the hold, and only once', async () => {
    const { output, seen } = rig(() => false)
    output.restartAt(0)
    output.line('relayPending', 2, 'ask')
    output.line('relayData', 1, 'line-1')
    // The stream drops before the chat was ready: the reattach replays from the cursor.
    output.restartAt()
    output.line('relayPending', 2, 'ask')
    output.line('relayData', 1, 'line-1')
    output.line('relayData', 2, 'ask')
    await output.release()
    await settle()
    expect(seen).toEqual(['ask', 'line-1'])
  })

  it("runs one ack and keeps at most one waiting while the journal can't save, however often it is asked", async () => {
    const { output, acks, durable, releaseDurable } = rig()
    output.restartAt(0)
    output.line('relayData', 1, 'line-1')
    const first = output.settle(true, 1)
    await settle()
    await settle()
    // Stalled on the journal; every ask meanwhile joins the one waiting behind it.
    output.line('relayData', 2, 'line-2')
    const asks = Array.from({ length: 1000 }, (_, at) => output.settle(true, at))
    await settle()
    expect(durable).toHaveBeenCalledTimes(1)
    expect(new Set(asks).size).toBe(1)
    await releaseDurable()
    await releaseDurable()
    await Promise.all([first, ...asks])
    expect(durable).toHaveBeenCalledTimes(2)
    // The waiting one ran after the stall, so the latest line is acked.
    expect(acks.at(-1)).toBe(2)
  })

  it('forgets a request once an attach shows the daemon no longer holds it, keeping open ones', () => {
    const { output } = rig()
    output.restartAt(0)
    for (let seq = 1; seq <= 100; seq += 1) {
      output.line('relayPending', seq, `ask-${seq}`)
    }
    output.deliveredPending.forgetSettled(100, [7])
    expect(output.deliveredPending.size).toBe(1)
    // The one still open is never asked twice.
    output.line('relayPending', 7, 'ask-7')
    expect(output.deliveredPending.size).toBe(1)
  })

  it('keeps held output under its cap: the oldest goes behind one cursor entry, held requests stay', () => {
    const held = [
      { seq: 1, line: 'aaaa' },
      { seq: null, line: 'request' },
      { seq: 2, line: 'bbbb' },
      { seq: 3, line: 'cccc' },
      { seq: 4, line: 'dddd' }
    ]
    expect(cutHeldOutput(held, 16, 16)).toBeNull()
    const cut = cutHeldOutput(held, 16, 12)
    expect(cut).toEqual({
      held: [
        { seq: null, line: 'request' },
        { seq: 3, line: '' },
        { seq: 4, line: 'dddd' }
      ],
      chars: 4,
      through: 3
    })
  })

  it('does not redeliver a pending request on reconnect after release() already handed it on', async () => {
    const stdout = new Readable({ read() {} })
    const delivered: string[] = []
    const req7 = JSON.stringify({ id: 7, method: 'ask' })
    stdout.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split('\n').filter(Boolean)) {
        delivered.push(line)
        if (line === req7) {
          stdout.pause()
        }
      }
    })

    const output = new RelayedProviderOutput({
      stdout,
      passWhileHeld: () => false,
      ack: async () => {}
    })
    output.restartAt(0)
    output.line('relayPending', 7, req7)
    output.line('relayData', 8, JSON.stringify({ n: 8 }))

    await settle()
    void output.release()
    await settle()

    expect(delivered.filter((line) => line === req7)).toHaveLength(1)
    expect(output.holding).toBe(true)

    output.restartAt()
    expect(output.deliveredPending.has(7)).toBe(true)

    output.line('relayPending', 7, req7)
    stdout.resume()
    await output.release()
    await settle()

    expect(delivered.filter((line) => line === req7)).toHaveLength(1)
  })

  it('clears consumed slots immediately in RelayedProviderHeldOutput during a 1024-turn slow drain and compacts past it', () => {
    const windowSize = 128
    const lineChars = 16 * 1024
    const maxChars = windowSize * lineChars
    const held = new RelayedProviderHeldOutput(maxChars)

    const makeLine = (seq: number): string => {
      const prefix = `${seq}:`
      return prefix + 'x'.repeat(lineChars - prefix.length)
    }

    for (let seq = 1; seq <= windowSize; seq += 1) {
      expect(held.hold(seq, makeLine(seq), true)).toBeNull()
    }

    for (let turn = 1; turn <= 1_024; turn += 1) {
      expect(held.next()).toBeDefined()
      const nextSeq = windowSize + turn
      expect(held.hold(nextSeq, makeLine(nextSeq), true)).toBeNull()
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects private held slots to verify cleared references
    const internal = held as unknown as {
      lines: ({ seq: number | null; line: string } | undefined)[]
      releasedTo: number
    }
    let retainedConsumedSlots = 0
    let retainedConsumedChars = 0
    for (let i = 0; i < internal.releasedTo; i += 1) {
      const slot = internal.lines[i]
      if (slot && slot.line.length > 0) {
        retainedConsumedSlots += 1
        retainedConsumedChars += slot.line.length
      }
    }

    expect(internal.releasedTo).toBe(1_024)
    expect(held.retainedEntries).toBe(windowSize)
    expect(retainedConsumedSlots).toBe(0)
    expect(retainedConsumedChars).toBe(0)

    // One more turn compacts the backing array so array length stays O(windowSize).
    expect(held.next()).toBeDefined()
    expect(internal.releasedTo).toBe(0)
    expect(internal.lines.length).toBe(windowSize - 1)
  })

  it('drops saved lines for named items when merging attach metadata with a pre-release local held cut', () => {
    const namedKey = JSON.stringify(['t1', 'm'])
    const delta = (seq: number, itemId = 'm') =>
      JSON.stringify({
        method: 'item/agentMessage/delta',
        params: { threadId: 't1', itemId, delta: `${seq}:body` }
      })
    const localCut = new RelayedProviderContinuation(
      CODEX_RELAY_ITEM_CONTINUATION,
      'r-merge',
      15,
      15
    )
    const fromAttach = attachContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r-merge', 10, {
      ...EMPTY_RELAY_ATTACH,
      replayThroughSeq: 25,
      truncatedThrough: 10,
      cutKeys: [namedKey],
      savedThrough: 20
    })
    expect(fromAttach).not.toBeNull()
    localCut.mergeAttach(fromAttach!)

    // Saved lines 16..20 for the named item are dropped, never replayed onto a continuation row.
    for (let seq = 16; seq <= 20; seq += 1) {
      expect(localCut.lines(seq, delta(seq, 'm'), undefined)).toEqual([])
    }
    // Past savedThrough, the named item continues on a continuation row.
    const pastSaved = localCut.lines(21, delta(21, 'm'), undefined)
    expect(pastSaved).toHaveLength(1)
    const continuedId = jsonProperty(jsonProperty(JSON.parse(pastSaved[0]!), 'params'), 'itemId')
    expect(typeof continuedId === 'string' && codexRelayContinuedItemId(continuedId)).not.toBeNull()

    // An unnamed item cut by the local held cut still moves to a continuation row at seq 16.
    const unnamedOut = localCut.lines(16, delta(16, 'other'), undefined)
    expect(unnamedOut).toHaveLength(1)
    const unnamedId = jsonProperty(jsonProperty(JSON.parse(unnamedOut[0]!), 'params'), 'itemId')
    expect(typeof unnamedId === 'string' && codexRelayContinuedItemId(unnamedId)).not.toBeNull()
  })

  it('keeps RelayedProviderContinuation.started bounded as complete items pass through', () => {
    const continuation = new RelayedProviderContinuation(
      {
        item: (line) => {
          const parsed: unknown = JSON.parse(line)
          const key = jsonProperty(parsed, 'k')
          return typeof key === 'string'
            ? {
                key,
                start: jsonProperty(parsed, 's') === true,
                end: jsonProperty(parsed, 'e') === true
              }
            : null
        },
        rekey: (line) => line,
        start: (line) => line
      },
      'r-bound',
      1,
      10_000
    )

    for (let i = 1; i <= 500; i += 1) {
      continuation.lines(i * 2, JSON.stringify({ k: `one-shot-${i}`, s: true, e: true }), undefined)
      continuation.lines(i * 2 + 1, JSON.stringify({ k: `pair-${i}`, s: true }), undefined)
      continuation.lines(i * 2 + 2, JSON.stringify({ k: `pair-${i}`, e: true }), undefined)
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects private continuation sets to verify bounded retention
    const internal = continuation as unknown as { started: Set<string>; moved: Map<string, string> }
    expect(internal.started.size).toBe(0)
    expect(internal.moved.size).toBe(0)
  })

  it('stops pushing remaining continuation-expanded lines when freeze() or stop() runs on the first line', async () => {
    for (const mode of ['freeze', 'stop'] as const) {
      const stdout = new Readable({ read() {} })
      const pushed: string[] = []
      let output!: RelayedProviderOutput
      stdout.on('data', (chunk: Buffer) => {
        for (const line of chunk.toString().split('\n').filter(Boolean)) {
          pushed.push(line)
          if (pushed.length === 1) {
            if (mode === 'freeze') {
              output.freeze()
            } else {
              output.stop()
            }
          }
        }
      })
      await settle()
      output = new RelayedProviderOutput({
        stdout,
        ack: async () => {}
      })
      output.restartAt(0)
      output.continueWith(
        new RelayedProviderContinuation(
          {
            item: () => ({ key: 'm', start: false, end: true }),
            rekey: (line) => line,
            start: (line) => line,
            finish: () => ['expanded-1', 'expanded-2', 'expanded-3']
          },
          'r-exp',
          0,
          10
        )
      )
      output.line('relayData', 1, 'end-line')
      expect(pushed).toEqual(['expanded-1'])
    }
  })

  it('keeps savedKeys and cutKeys bounded across repeated authoritative attach merges while an item remains moved', () => {
    const base = attachContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r-merges', 5, {
      ...EMPTY_RELAY_ATTACH,
      replayThroughSeq: 10,
      truncatedThrough: 5,
      cutKeys: [JSON.stringify(['t1', 'active'])],
      savedThrough: 5
    })!
    // Move 'active' so the continuation stays alive across subsequent attaches.
    base.lines(
      6,
      JSON.stringify({
        method: 'item/agentMessage/delta',
        params: { threadId: 't1', itemId: 'active', delta: 'hi' }
      }),
      undefined
    )

    for (let i = 1; i <= 100; i += 1) {
      const next = attachContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r-merges', 10 + i, {
        ...EMPTY_RELAY_ATTACH,
        replayThroughSeq: 20 + i,
        truncatedThrough: 10 + i,
        cutKeys: [JSON.stringify(['t1', 'active']), JSON.stringify(['t1', `done-${i}`])],
        savedThrough: 10 + i
      })!
      base.mergeAttach(next)
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects private continuation metadata bounds
    const internal = base as unknown as {
      cutKeys: Set<string> | null
      savedKeys: Set<string> | null
    }
    expect(internal.savedKeys?.size).toBe(2)
    expect(internal.cutKeys?.size).toBe(2)
  })
})
