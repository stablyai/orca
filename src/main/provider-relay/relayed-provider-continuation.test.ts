import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import { createCodexRelayAckFloor } from '../codex/app-server/codex-relay-ack-floor'
import {
  CODEX_RELAY_CONTINUATION_RETIRED,
  CODEX_RELAY_ITEM_CONTINUATION
} from '../codex/app-server/codex-relay-item-continuation'
import { createProviderRecordReader } from '../provider-process/provider-record-reader'
import { EMPTY_RELAY_ATTACH } from './fake-provider-relay-channel.test-fixture'
import { attachContinuation, RelayedProviderContinuation } from './relayed-provider-continuation'
import { RelayedProviderOutput } from './relayed-provider-output'

const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('relayed provider continuation across held cuts', () => {
  it('preserves awaited attach continuation state across a held-entry cap cut until the item resumes', async () => {
    const stdout = new Readable({ read() {} })
    const namedKey = JSON.stringify(['t1', 'm'])
    const delta = (itemId: string, text: string) =>
      JSON.stringify({
        method: 'item/agentMessage/delta',
        params: { threadId: 't1', itemId, delta: text }
      })
    const cuts: number[] = []
    const output = new RelayedProviderOutput({
      stdout,
      passWhileHeld: () => false,
      heldMaxEntries: 4,
      ack: async () => {},
      onHeldCut: (through, dropped) => {
        cuts.push(through)
        output.extendContinuation(
          () =>
            new RelayedProviderContinuation(
              CODEX_RELAY_ITEM_CONTINUATION,
              'r-await',
              through,
              through
            ),
          through,
          dropped
        )
      }
    })
    const continuation = attachContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r-await', 10, {
      ...EMPTY_RELAY_ATTACH,
      replayThroughSeq: 15,
      truncatedThrough: 10,
      cutKeys: [namedKey],
      savedThrough: 10,
      openWork: { turn: [['t1']] }
    })!
    output.continueWith(continuation)

    const seen: unknown[] = []
    const reader = createProviderRecordReader({
      stdout: Object.assign(stdout, { relayRecords: output.recordTaking }),
      onRecord: (record) => {
        seen.push(record)
        if (seen.length === 1) {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    await settle()
    output.restartAt(10)
    output.line('relayData', 11, JSON.stringify({ method: 'other/event', params: { n: 11 } }))
    output.line('relayData', 12, JSON.stringify({ method: 'other/event', params: { n: 12 } }))
    const released = output.release()
    await settle()
    expect(seen).toHaveLength(1)

    // Small incoming records exceed heldMaxEntries while paused and trigger a held cut.
    for (let seq = 13; seq <= 20; seq += 1) {
      output.line('relayData', seq, JSON.stringify({ method: 'other/event', params: { n: seq } }))
    }
    expect(cuts.length).toBeGreaterThan(0)

    // Resume and drain unrelated retained records past replayThrough; continuation must stay active.
    reader.resume()
    await released
    await settle()
    expect(continuation.done).toBe(false)

    // When `m` later resumes, its delta must move onto a continuation row, not overwrite saved `m`.
    output.line('relayData', 21, delta('m', 'suffix-only'))
    await settle()
    const itemDelta = seen.find(
      (record) => jsonProperty(record, 'method') === 'item/agentMessage/delta'
    )
    expect(jsonProperty(jsonProperty(itemDelta, 'params'), 'itemId')).toBe('relay:r-await:21:m')
  })

  it('retires already-moved continuation rows under backpressure when a cap cut drops their completion', async () => {
    const stdout = new Readable({ read() {} })
    const pushSpy = vi.spyOn(stdout, 'push')
    const ackFloor = createCodexRelayAckFloor()
    const delta = (itemId: string, pad = 'd'.repeat(160)) =>
      JSON.stringify({
        method: 'item/agentMessage/delta',
        params: { threadId: 't1', itemId, delta: pad }
      })
    const completed = (itemId: string) =>
      JSON.stringify({
        method: 'item/completed',
        params: {
          threadId: 't1',
          item: { id: itemId, type: 'agentMessage', status: 'completed', text: 'full text' }
        }
      })

    const cuts: number[] = []
    const output = new RelayedProviderOutput({
      stdout,
      passWhileHeld: () => false,
      heldMaxChars: 512,
      ackFloor,
      ack: async () => {},
      onHeldCut: (through, dropped) => {
        cuts.push(through)
        output.extendContinuation(
          () =>
            new RelayedProviderContinuation(
              CODEX_RELAY_ITEM_CONTINUATION,
              'r-retire',
              through,
              through
            ),
          through,
          dropped
        )
      }
    })
    output.continueWith(
      attachContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r-retire', 1, {
        ...EMPTY_RELAY_ATTACH,
        replayThroughSeq: 10,
        truncatedThrough: 1
      })
    )

    const seen: { method: unknown; itemId: unknown }[] = []
    const reader = createProviderRecordReader({
      stdout: Object.assign(stdout, { relayRecords: output.recordTaking }),
      onRecord: (record) => {
        const method = jsonProperty(record, 'method')
        const params = jsonProperty(record, 'params')
        const itemId =
          jsonProperty(params, 'itemId') ?? jsonProperty(jsonProperty(params, 'item'), 'id')
        seen.push({ method, itemId })
        if (method === 'item/agentMessage/delta') {
          reader.pause()
        }
      },
      onRejected: () => {},
      onFatal: () => {}
    })
    await settle()
    output.restartAt(1)
    // Deliver a continuation delta for `m`, then pause with another entry still held.
    output.line('relayData', 2, delta('m', 'part-1'))
    output.line('relayData', 3, JSON.stringify({ method: 'other/event', params: { n: 3 } }))
    const released = output.release()
    await settle()
    expect(seen).toEqual([{ method: 'item/agentMessage/delta', itemId: 'relay:r-retire:2:m' }])
    expect(output.continuationMappings()).toBe(1)

    const pushesWhilePausedBeforeCut = pushSpy.mock.calls.length
    // While paused, `m` completes and subsequent traffic triggers a cap cut dropping `completed('m')`.
    output.line('relayData', 4, completed('m'))
    for (let seq = 5; seq <= 12; seq += 1) {
      output.line(
        'relayData',
        seq,
        JSON.stringify({ method: 'other/event', params: { seq, pad: 'x'.repeat(160) } })
      )
    }
    expect(cuts.length).toBeGreaterThan(0)
    expect(output.continuationMappings()).toBe(0)
    // Backpressure respected: no retirement lines are pushed while the reader is paused.
    await settle()
    expect(pushSpy.mock.calls.length).toBe(pushesWhilePausedBeforeCut)

    // Resuming delivers the full Codex finish() sequence (rekeyed completion, retirement, saved-row completion).
    reader.resume()
    await released
    await settle()
    expect(seen).toContainEqual({ method: 'item/completed', itemId: 'relay:r-retire:2:m' })
    expect(seen).toContainEqual({
      method: CODEX_RELAY_CONTINUATION_RETIRED,
      itemId: 'relay:r-retire:2:m'
    })
    expect(seen).toContainEqual({ method: 'item/completed', itemId: 'm' })
    expect(ackFloor.floor(12, 0)).toBeNull()
  })
})
