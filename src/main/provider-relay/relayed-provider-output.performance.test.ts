// Backpressure, cancellation, and tail-overflow contracts for relayed provider replay:
// pausing or stopping a held replay mid-release bounds subsequent stdout pushes, buffered bytes,
// and retained held memory independently of total replay length at N and 10N, while resuming
// preserves exact ordering and unread durability.
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import { createProviderRecordReader } from '../provider-process/provider-record-reader'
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

    expect(results[0]).toEqual({ pushesWhilePaused: 1, bufferedWhilePaused: 0 })
    expect(results[1]).toEqual({ pushesWhilePaused: 1, bufferedWhilePaused: 0 })
  })

  it('performs zero pushes after stop(), freeze(), or stdout.destroy() mid-replay at N and 10N', async () => {
    const pad = 's'.repeat(1_024)

    for (const mode of ['stop', 'freeze', 'destroy'] as const) {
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
        const pushesBefore = pushSpy.mock.calls.length
        if (mode === 'stop') {
          output.stop()
        } else if (mode === 'freeze') {
          output.freeze()
        } else {
          stdout.destroy()
        }
        await settlePromise(released)
        await drainTurns()
        afterStopCounts.push(pushSpy.mock.calls.length - pushesBefore)
      }
      expect(afterStopCounts).toEqual([0, 0])
    }
  })

  it('bounds held memory via tail-overflow during paused release at N and 10N', async () => {
    const maxChars = 8 * 1024
    const maxEntries = 32
    const pad = 't'.repeat(512)

    for (const incoming of [100, 1_000]) {
      const stdout = new Readable({ read() {} })
      let overflowTriggered = 0
      const output = new RelayedProviderOutput({
        stdout,
        passWhileHeld: () => false,
        ack: async () => {},
        heldMaxChars: maxChars,
        heldMaxEntries: maxEntries,
        onTailOverflow: () => {
          overflowTriggered += 1
        }
      })
      stdout.on('data', () => {
        stdout.pause()
      })
      await settle()
      output.restartAt(0)
      output.line('relayData', 1, JSON.stringify({ n: 1, pad }))
      output.line('relayData', 2, JSON.stringify({ n: 2, pad }))
      const released = output.release()
      await drainTurns()

      for (let seq = 3; seq <= incoming + 2; seq += 1) {
        output.line('relayData', seq, JSON.stringify({ n: seq, pad }))
      }
      const held = output.heldStats
      expect(held).not.toBeNull()
      expect(held!.retainedChars).toBeLessThanOrEqual(maxChars)
      expect(held!.retainedEntries).toBeLessThanOrEqual(maxEntries)

      stdout.removeAllListeners('data')
      stdout.on('data', () => {})
      stdout.resume()
      await settlePromise(released)
      expect(overflowTriggered).toBe(1)
    }
  })
})
