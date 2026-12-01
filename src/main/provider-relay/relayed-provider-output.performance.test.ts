// Backpressure and cancellation contract: pausing or stopping a held replay mid-release bounds
// subsequent stdout pushes, buffered stream bytes, and retained held characters independently of
// total replay length at N and 10N, while resuming preserves exact ordering and unread durability.
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import { createProviderRecordReader } from '../provider-process/provider-record-reader'
import { RelayedProviderOutput } from './relayed-provider-output'

const settle = () => new Promise((resolve) => setImmediate(resolve))

async function drainTurns(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await settle()
  }
}

describe('relayed provider output replay pump performance contract', () => {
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
      await output.settle()
      expect(acks).toEqual([1])

      reader.resume()
      await released
      await settle()
      expect(taken).toHaveLength(total)
      expect(taken[0]).toBe(1)
      expect(taken[total - 1]).toBe(total)
      expect(taken.every((n, index) => n === index + 1)).toBe(true)
      await output.settle()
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
      await released
      await settle()
      expect(taken).toEqual([1, 2, tailSeq])
      await output.settle()
      expect(acks.at(-1)).toBe(tailSeq)
    }

    // Retained entries plateau identically at 10,000 and 100,000 blank records.
    expect(retainedEntriesAtScale[0]).toBe(retainedEntriesAtScale[1])
    expect(retainedEntriesAtScale[1]).toBeLessThanOrEqual(3)
  })
})
