import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { RelayedProviderOutput } from './relayed-provider-output'
import { cutHeldOutput } from './relayed-provider-held-output'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import { createProviderRecordReader } from '../provider-process/provider-record-reader'
import { DaemonProtocolError } from '../daemon/protocol/daemon-errors'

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
  it('keeps one journal barrier across attachment changes and settles canceled callers', async () => {
    const started = Promise.withResolvers<void>()
    const journal = Promise.withResolvers<boolean>()
    const durable = vi
      .fn(async () => true)
      .mockImplementationOnce(() => {
        started.resolve()
        return journal.promise
      })
    const acks: number[] = []
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      durable,
      ack: async (seq) => acks.push(seq)
    })
    output.line('relayData', 1, 'first attachment')
    const canceled = [output.settle(true, 1)]
    await started.promise
    for (let seq = 2; seq <= 24; seq++) {
      output.restartAt(0)
      output.line('relayData', seq, 'replayed')
      canceled.push(output.settle(true, seq))
      await settle()
      await settle()
    }
    output.restartAt(0)
    expect(durable).toHaveBeenCalledTimes(1)
    expect(acks).toEqual([])
    await Promise.all(canceled)

    output.line('relayData', 25, 'latest attachment')
    const current = output.settle(true, 25)
    journal.resolve(true)
    await current
    expect(durable).toHaveBeenCalledTimes(2)
    expect(acks).toEqual([25])
  })

  it('leaves an open item whole after the first ask starts its kept span', async () => {
    const acks: [number, number | undefined][] = []
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      ackFloor: { observe: () => {}, floor: () => 1 },
      ack: async (seq, keepFrom) => {
        acks.push([seq, keepFrom])
        return { ackedThrough: keepFrom === undefined ? seq : keepFrom - 1 }
      }
    })
    output.line('relayData', 1, 'item start')
    await output.settle(true, 1)
    output.line('relayData', 2, 'item update')
    await output.settle()
    expect(acks).toEqual([
      [1, 1],
      [2, 1]
    ])
    await output.settle(true, 2)
    expect(acks).toEqual([
      [1, 1],
      [2, 1],
      [2, undefined]
    ])
  })

  it('keeps the span a short first answer opened until a new ask', async () => {
    const acks: unknown[] = []
    const saves: boolean[] = []
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      ackFloor: { observe: () => {}, floor: () => 1 },
      durable: async (force) => {
        saves.push(force)
        return true
      },
      ack: async (seq, keepFrom, flags) => {
        acks.push([seq, keepFrom, flags?.cut === true])
        return { ackedThrough: keepFrom === undefined ? seq : keepFrom - 1 }
      }
    })
    output.line('relayData', 1, 'item start')
    // The daemon asked through 3; lines 2 and 3 are still on their way.
    await output.settle(true, 3)
    for (const seq of [2, 3, 4]) {
      output.line('relayData', seq, 'item update')
      await output.settle()
    }
    await output.settle(true, 4)
    expect(acks).toEqual([
      [1, 1, false],
      [2, 1, false],
      [3, 1, false],
      [4, 1, false],
      [4, undefined, true]
    ])
    // Saving stays forced only until the ask is met.
    expect(saves).toEqual([true, true, true, false, true])
  })

  it.each(['release', 'drain'])(
    'uses the saved forced ack to release kept output on %s after six asks',
    async (wake) => {
      let scheduled: (() => void) | undefined
      let maySave = false
      const sent: [number, number | undefined][] = []
      const output = new RelayedProviderOutput({
        stdout: new Readable({ read() {} }),
        passWhileHeld: () => false,
        durable: async (force) => force && maySave,
        ack: async (seq, keepFrom) => {
          sent.push([seq, keepFrom])
          return { ackedThrough: keepFrom === undefined ? seq : keepFrom - 1 }
        },
        scheduleAck: (run) => {
          scheduled = run
          return () => {
            scheduled = undefined
          }
        }
      })
      if (wake === 'drain') {
        output.recordTaking.claim()
      }
      output.line('relayData', 1, 'line')
      for (let ask = 0; ask < 6; ask++) {
        await output.settle(true, 1)
      }
      expect(sent).toEqual([[1, 1]])
      maySave = true
      await output.release()
      scheduled?.()
      await settle()
      await settle()
      if (wake === 'drain') {
        expect(sent).toEqual([[1, 1]])
        output.recordTaking.taken()
        scheduled?.()
        await settle()
        await settle()
      }
      expect(sent).toEqual([
        [1, 1],
        [1, undefined]
      ])
      expect(output.ackedThrough(1)).toBe(true)
      output.stop()
    }
  )

  it.each(['restart', 'stop'])('ignores a late ack reply and cut after %s', async (end) => {
    const sent = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<unknown>()
    const released = vi.fn()
    const scheduleAck = vi.fn(() => () => {})
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      ackFloor: { observe: () => {}, floor: () => 1, released },
      ack: () => {
        sent.resolve()
        return reply.promise
      },
      scheduleAck
    })
    output.line('relayData', 1, 'one')
    const pending = output.settle(true, 1)
    await sent.promise
    if (end === 'restart') {
      output.restartAt(0)
    } else {
      output.stop()
    }
    reply.resolve({ ackedThrough: 1, truncatedThrough: 1 })
    await pending
    expect(output.ackedThrough(1)).toBe(false)
    expect(released).not.toHaveBeenCalled()
    expect(scheduleAck).toHaveBeenCalledTimes(1)
  })

  it.each(['journal failed', 'relay refused'])('stops ack work after %s', async (failure) => {
    const durable = vi.fn(async () => {
      if (failure === 'journal failed') {
        throw new Error('journal failed')
      }
      return true
    })
    const ack = vi.fn(async () => {
      throw new DaemonProtocolError('Relay not attached to this client')
    })
    const output = new RelayedProviderOutput({ stdout: new Readable({ read() {} }), durable, ack })
    output.line('relayData', 1, 'one')
    await output.settle(true, 1)
    for (let seq = 2; seq < 7; seq++) {
      output.line('relayData', seq, 'more')
      await output.settle(true, seq)
    }
    expect(durable).toHaveBeenCalledTimes(1)
    expect(ack).toHaveBeenCalledTimes(failure === 'relay refused' ? 1 : 0)
  })

  it.each(['restart', 'stop'])(
    'drops a stalled durability result and its waiting ack after %s',
    async (end) => {
      const { output, acks, durable, releaseDurable } = rig()
      const entered = Promise.withResolvers<void>()
      const save = Promise.withResolvers<boolean>()
      durable.mockImplementationOnce(() => {
        entered.resolve()
        return save.promise
      })
      output.line('relayData', 1, 'one')
      const first = output.settle(true, 1)
      await entered.promise
      const waiting = output.settle(true, 2)
      if (end === 'restart') {
        output.restartAt(0)
        output.line('relayData', 1, 'replayed')
      } else {
        output.stop()
      }
      save.resolve(true)
      await releaseDurable()
      await Promise.all([first, waiting])
      expect(acks).toEqual([])
      expect(durable).toHaveBeenCalledTimes(1)
      output.stop()
    }
  )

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

  it('a reconnect between release slices asks again only the requests still held', async () => {
    const { output, seen } = rig(() => false)
    output.restartAt(0)
    output.line('relayPending', 100, 'ask-handed-on')
    output.line('relayData', 1, 'x'.repeat(64 * 1024))
    output.line('relayPending', 101, 'ask-still-held')
    void output.release()
    // The first slice handed on the first request; the connection drops before the next slice.
    output.restartAt()
    await settle()
    output.line('relayPending', 100, 'ask-handed-on')
    output.line('relayPending', 101, 'ask-still-held')
    await settle()
    expect(seen.filter((line) => line.startsWith('ask'))).toEqual([
      'ask-handed-on',
      'ask-still-held'
    ])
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
      ack: async (seq, keepFrom, flags) => {
        acks.push([seq, keepFrom, flags])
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

  it('keeps unread pushed records when a forced ack covers later held output', async () => {
    const acks: unknown[][] = []
    const stdout = new Readable({ read() {} })
    const output = new RelayedProviderOutput({
      stdout,
      durable: async () => true,
      passWhileHeld: () => false,
      ack: async (seq, keepFrom, flags) => {
        acks.push([seq, keepFrom, flags])
      }
    })
    output.recordTaking.claim()
    output.restartAt(0)
    output.line('relayData', 1, 'a'.repeat(40_000))
    output.line('relayData', 2, 'b'.repeat(40_000))
    output.line('relayData', 3, 'held-3')
    const releasing = output.release()
    // First release slice pushed 1 and 2 (> 64 KiB) while 3 stays held; reader took only 1.
    output.recordTaking.taken()
    await output.settle(true, 3)
    expect(acks[0]).toEqual([3, 2, { held: true }])
    output.stop()
    await releasing
  })
})
