import { describe, expect, it } from 'vitest'
import { readErrorBody } from '../../../../.github/scripts/pr-test-loc-summary.mjs'
import { bytesOf, enqueue, steppedStream } from './pr-test-loc-stepped-stream.mjs'

describe('bounded error-body reads', () => {
  it('cancels and releases error-body streams at the timeout and the byte cap', async () => {
    const observed = (source) => {
      const stats = { pulledBytes: 0, cancelled: false }
      const stream = new ReadableStream(
        {
          pull(controller) {
            return source(controller, stats)
          },
          cancel() {
            stats.cancelled = true
            return source.cancelResult
          }
        },
        { highWaterMark: 0 }
      )
      return { stats, stream, response: new Response(stream, { status: 403 }) }
    }
    // Far larger than the cap but finite, so a missing cap fails the assertions instead of hanging.
    const endless = (controller, stats) => {
      if (stats.pulledBytes >= 1024 * 1024) {
        controller.close()
        return
      }
      stats.pulledBytes += 4096
      controller.enqueue(new Uint8Array(4096).fill(0x61))
    }
    const silent = () => new Promise(() => {})

    const capped = observed(endless)
    const cappedRead = await readErrorBody(capped.response, 5_000, { maxBytes: 16 * 1024 })
    expect(cappedRead.state).toBe('truncated')
    expect(Buffer.byteLength(cappedRead.text)).toBe(16 * 1024)
    expect(capped.stats.pulledBytes).toBeLessThanOrEqual(16 * 1024 + 2 * 4096)
    expect(capped.stats.cancelled).toBe(true)
    expect(capped.stream.locked).toBe(false)

    const stalled = observed(silent)
    const stalledRead = await readErrorBody(stalled.response, 20)
    expect(stalledRead.state).toBe('timed-out')
    expect(stalled.stats.cancelled).toBe(true)
    expect(stalled.stream.locked).toBe(false)

    const neverCancels = Object.assign(silent, { cancelResult: new Promise(() => {}) })
    const stuck = observed(neverCancels)
    const started = performance.now()
    await expect(readErrorBody(stuck.response, 20)).resolves.toMatchObject({ state: 'timed-out' })
    expect(performance.now() - started).toBeLessThan(3_000)
    expect(stuck.stats.cancelled).toBe(true)

    // Always-ready empty chunks resolve as microtasks; only the per-chunk deadline check stops them in time.
    const busy = observed((controller, stats) => {
      stats.reads = (stats.reads ?? 0) + 1
      if (stats.reads > 200_000) {
        controller.close()
        return
      }
      controller.enqueue(new Uint8Array(0))
    })
    await expect(readErrorBody(busy.response, 20)).resolves.toMatchObject({ state: 'timed-out' })
    expect(busy.stats.cancelled).toBe(true)
  })

  it('copies split, empty and exact-cap chunks into bounded owned storage', async () => {
    const split = steppedStream([
      enqueue('{"mess'),
      enqueue(''),
      enqueue('age":"API rate limit exceeded"}'),
      enqueue('')
    ])
    await expect(readErrorBody(split.response, 5_000)).resolves.toEqual({
      text: '{"message":"API rate limit exceeded"}',
      state: 'complete'
    })

    const exact = steppedStream([enqueue('1234'), enqueue(''), enqueue('5678'), enqueue('')])
    await expect(readErrorBody(exact.response, 5_000, { maxBytes: 8 })).resolves.toEqual({
      text: '12345678',
      state: 'complete'
    })
    expect(exact.stats.cancelled).toBe(false)

    for (const tail of ['56789', '5678', '9']) {
      const chunks =
        tail === '9'
          ? [enqueue('12345678'), enqueue('9')]
          : [enqueue('1234'), enqueue(tail), enqueue('9')]
      const over = steppedStream(chunks)
      await expect(readErrorBody(over.response, 5_000, { maxBytes: 8 })).resolves.toEqual({
        text: '12345678',
        state: 'truncated'
      })
      expect(over.stats.cancelled).toBe(true)
      expect(over.stream.locked).toBe(false)
    }

    // The reader must copy: mutating an already-delivered chunk cannot change the result.
    const first = bytesOf('aaaa')
    const owned = steppedStream([
      (controller) => controller.enqueue(first),
      (controller) => {
        first.fill(0x7a)
        controller.enqueue(bytesOf('bbbb'))
      }
    ])
    await expect(readErrorBody(owned.response, 5_000)).resolves.toEqual({
      text: 'aaaabbbb',
      state: 'complete'
    })
  })

  it('judges bytes and EOF by the deadline at the moment each read settles', async () => {
    const run = async (lateStep) => {
      let clock = 0
      const body = steppedStream([
        enqueue('{"message":"API rate limit exceeded"}'),
        (controller) => {
          clock += lateStep.advanceMs
          lateStep.act(controller)
        }
      ])
      return readErrorBody(body.response, 20, { now: () => clock })
    }
    const close = (controller) => controller.close()
    const more = enqueue(' ')
    await expect(run({ advanceMs: 10, act: close })).resolves.toMatchObject({ state: 'complete' })
    await expect(run({ advanceMs: 30, act: close })).resolves.toMatchObject({ state: 'timed-out' })
    await expect(run({ advanceMs: 30, act: more })).resolves.toMatchObject({ state: 'timed-out' })
  })
})
