import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { RelayedProviderOutput } from './relayed-provider-output'
import { RelayedProviderHeldOutput, cutHeldOutput } from './relayed-provider-held-output'
import { attachContinuation } from './relayed-provider-continuation'
import { EMPTY_RELAY_ATTACH } from './fake-provider-relay-channel.test-fixture'
import { CODEX_RELAY_ITEM_CONTINUATION } from '../codex/app-server/codex-relay-item-continuation'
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

  it('pauses held replay release when the reader pauses and resumes in exact order without acking unread lines', async () => {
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
    // Wait a turn so `stdout` enters flowing mode before held replay release starts.
    await settle()
    output.restartAt(0)
    const pad = 'x'.repeat(256)
    const total = 1_000
    for (let n = 1; n <= total; n += 1) {
      output.line('relayData', n, JSON.stringify({ n, pad }))
    }
    const released = output.release()
    for (let turn = 0; turn < 10; turn += 1) {
      await settle()
    }
    expect(taken).toEqual([1])
    expect(pushSpy).toHaveBeenCalledTimes(1)
    expect(stdout.readableLength).toBe(0)
    expect(output.holding).toBe(true)
    await output.settle()
    expect(acks).toEqual([1])

    reader.resume()
    await released
    await settle()
    expect(output.holding).toBe(false)
    expect(taken).toHaveLength(total)
    expect(taken.every((n, index) => n === index + 1)).toBe(true)
    await output.settle()
    expect(acks).toEqual([1, total])
  })

  it('honors stdout.push() backpressure in pull mode and resumes via _read()', async () => {
    const stdout = new Readable({ highWaterMark: 64, read() {} })
    const pushSpy = vi.spyOn(stdout, 'push')
    const output = new RelayedProviderOutput({
      stdout,
      passWhileHeld: () => false,
      ack: async () => {}
    })
    output.restartAt(0)
    const total = 40
    for (let n = 1; n <= total; n += 1) {
      output.line('relayData', n, `line-${String(n).padStart(2, '0')}-${'a'.repeat(32)}`)
    }
    const released = output.release()
    for (let turn = 0; turn < 5; turn += 1) {
      await settle()
    }
    // Stopped as soon as highWaterMark was reached instead of pushing all 40 lines.
    expect(pushSpy.mock.calls.length).toBeLessThan(5)
    expect(output.holding).toBe(true)

    const seen: string[] = []
    stdout.setEncoding('utf8')
    const maxAttempts = total * 4
    let attempts = 0
    try {
      while ((output.holding || stdout.readableLength > 0) && attempts < maxAttempts) {
        const chunk: unknown = stdout.read()
        if (typeof chunk === 'string') {
          seen.push(...chunk.split('\n').filter(Boolean))
        }
        attempts += 1
        await settle()
      }
      expect(output.holding).toBe(false)
      await released
    } finally {
      output.stop()
    }
    expect(seen).toHaveLength(total)
    expect(
      seen.every((line, index) => line.startsWith(`line-${String(index + 1).padStart(2, '0')}-`))
    ).toBe(true)
  })

  it('cancels pending held replay slices immediately on stop() and stdout destroy()', async () => {
    for (const mode of ['stop', 'destroy'] as const) {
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
      const payload = 'y'.repeat(1_024)
      for (let seq = 1; seq <= 300; seq += 1) {
        output.line('relayData', seq, `${seq}:${payload}`)
      }
      const released = output.release()
      const pushedAfterFirstSlice = pushSpy.mock.calls.length
      expect(pushedAfterFirstSlice).toBeGreaterThan(0)
      expect(pushedAfterFirstSlice).toBeLessThan(300)

      if (mode === 'stop') {
        output.stop()
      } else {
        stdout.destroy()
      }
      await released
      for (let turn = 0; turn < 10; turn += 1) {
        await settle()
      }
      expect(pushSpy.mock.calls.length).toBe(pushedAfterFirstSlice)
    }
  })

  it('enforces the held-queue cap while release is paused without re-emitting released entries', async () => {
    const stdout = new Readable({ read() {} })
    const cuts: number[] = []
    const output = new RelayedProviderOutput({
      stdout,
      passWhileHeld: () => false,
      heldMaxChars: 512,
      onHeldCut: (through) => cuts.push(through),
      ack: async () => {}
    })
    const seen: string[] = []
    const reader = createProviderRecordReader({
      stdout: Object.assign(stdout, { relayRecords: output.recordTaking }),
      onRecord: (record) => {
        const id = String(jsonProperty(record, 'id'))
        seen.push(id)
        if (id === 'req-first') {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    await settle()
    output.restartAt(0)
    // Released before pause: must never be re-emitted when the cap cuts unreleased entries.
    output.line('relayPending', 1, JSON.stringify({ id: 'req-first' }))
    // Held after pause: request must survive cap cuts.
    output.line('relayPending', 2, JSON.stringify({ id: 'req-held' }))
    output.line('relayData', 3, JSON.stringify({ id: 'd3', pad: 'z'.repeat(120) }))
    const released = output.release()
    await settle()
    expect(seen).toEqual(['req-first'])

    for (let seq = 4; seq <= 25; seq += 1) {
      output.line('relayData', seq, JSON.stringify({ id: `d${seq}`, pad: 'z'.repeat(120) }))
    }
    expect(cuts.length).toBeGreaterThan(0)
    expect(output.heldChars()).toBeLessThanOrEqual(512)

    reader.resume()
    await released
    await settle()
    expect(seen.filter((id) => id === 'req-first')).toHaveLength(1)
    expect(seen).toContain('req-held')
    expect(seen.at(-1)).toBe('d25')
  })

  it('does not redeliver pending request on reconnect after it was already handed on', async () => {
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

  it('releases consumed payload references immediately in RelayedProviderHeldOutput during slow drain', () => {
    const windowSize = 128
    const lineChars = 16 * 1024
    const held = new RelayedProviderHeldOutput(windowSize * lineChars)
    const makeLine = (seq: number): string => `${seq}:${'x'.repeat(lineChars - `${seq}:`.length)}`

    for (let seq = 1; seq <= windowSize; seq += 1) {
      expect(held.hold(seq, makeLine(seq), true)).toBeNull()
    }
    for (let turn = 1; turn <= 1_024; turn += 1) {
      expect(held.next()).toBeDefined()
      expect(held.hold(windowSize + turn, makeLine(windowSize + turn), true)).toBeNull()
    }

    expect(held.retainedEntries).toBe(windowSize)
    expect(held.retainedConsumedSlots).toBe(0)
  })

  it('preserves savedThrough boundary and untouched started items across extendCut', () => {
    const namedKey = JSON.stringify(['t1', 'm'])
    const delta = (itemId: string, seq: number) =>
      JSON.stringify({
        method: 'item/agentMessage/delta',
        params: { threadId: 't1', itemId, delta: `${seq}:body` }
      })
    const continuation = attachContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r-cut', 10, {
      ...EMPTY_RELAY_ATTACH,
      replayThroughSeq: 25,
      truncatedThrough: 10,
      cutKeys: [namedKey],
      savedThrough: 20
    })
    expect(continuation).not.toBeNull()

    // Deliver a start for an unrelated item `u` before the local held cut.
    continuation!.lines(
      11,
      JSON.stringify({
        method: 'item/started',
        params: { threadId: 't1', item: { id: 'u', type: 'agentMessage', status: 'inProgress' } }
      }),
      undefined
    )

    // Cut drops only deltas for `m`; `u` is untouched and `m`'s lines 16..20 are still saved.
    continuation!.extendCut(15, [delta('m', 14), delta('m', 15)])

    for (let seq = 16; seq <= 20; seq += 1) {
      expect(continuation!.lines(seq, delta('m', seq), undefined)).toEqual([])
    }
    // Untouched item `u` keeps its original row identity (not rekeyed to a continuation).
    const uOut = continuation!.lines(21, delta('u', 21), undefined)
    expect(uOut).toEqual([delta('u', 21)])
  })

  it('finishes empty held release immediately even when stdout is paused', async () => {
    const stdout = new Readable({ read() {} })
    stdout.pause()
    const output = new RelayedProviderOutput({
      stdout,
      passWhileHeld: () => false,
      ack: async () => {}
    })
    await output.release()
    expect(output.holding).toBe(false)
  })

  it('stops between physical writes of an expanded continuation completion', async () => {
    const stdout = new Readable({ read() {} })
    const pushed: string[] = []
    const output = new RelayedProviderOutput({
      stdout,
      passWhileHeld: () => false,
      ack: async () => {}
    })
    stdout.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split('\n').filter(Boolean)) {
        pushed.push(line)
        if (pushed.length === 2) {
          output.stop()
        }
      }
    })
    await settle()
    const continuation = attachContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r-exp', 1, {
      ...EMPTY_RELAY_ATTACH,
      replayThroughSeq: 5,
      truncatedThrough: 1
    })
    output.continueWith(continuation)
    output.restartAt(1)
    output.line(
      'relayData',
      2,
      JSON.stringify({
        method: 'item/agentMessage/delta',
        params: { threadId: 't1', itemId: 'm', delta: 'part' }
      })
    )
    output.line(
      'relayData',
      3,
      JSON.stringify({
        method: 'item/completed',
        params: { threadId: 't1', item: { id: 'm', type: 'agentMessage', text: 'full' } }
      })
    )
    await output.release()
    await settle()
    // 1 delta + 1st record of the 3-record completion expansion, then stopped before the remaining 2.
    expect(pushed).toHaveLength(2)
  })

  it('mergeAttach keeps awaited cut items and open work alive across a local held cut', () => {
    const namedKey = JSON.stringify(['t1', 'm'])
    const delta = (itemId: string, seq: number) =>
      JSON.stringify({
        method: 'item/agentMessage/delta',
        params: { threadId: 't1', itemId, delta: `${seq}:body` }
      })
    const localCut = attachContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r-merge', 15, {
      ...EMPTY_RELAY_ATTACH,
      replayThroughSeq: 15,
      truncatedThrough: 15
    })!
    const attach = attachContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r-merge', 10, {
      ...EMPTY_RELAY_ATTACH,
      replayThroughSeq: 25,
      truncatedThrough: 10,
      cutKeys: [namedKey],
      savedThrough: 20,
      openWork: { turn: [['t1']] }
    })!
    localCut.mergeAttach(attach)

    // Saved lines 16..20 for `m` are dropped; unrelated lines 21..25 do not close the continuation while `m` is awaited.
    for (let seq = 16; seq <= 20; seq += 1) {
      expect(localCut.lines(seq, delta('m', seq), undefined)).toEqual([])
    }
    for (let seq = 21; seq <= 25; seq += 1) {
      localCut.lines(seq, JSON.stringify({ method: 'other/event', params: { seq } }), undefined)
    }
    expect(localCut.done).toBe(false)

    // When `m` resumes at seq 26, it still moves onto a continuation row instead of overwriting the saved row.
    const resumed = localCut.lines(26, delta('m', 26), undefined)
    expect(resumed).toHaveLength(1)
    expect(resumed[0]).toContain('relay:r-merge:26:m')
  })
})
