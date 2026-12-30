import { describe, expect, it, vi } from 'vitest'
import { WECOM_TEXT, utf8Bytes } from '#shared/connector-bot-wecom-contract'
import { wecomReplyText } from './wecom-reply-copy'
import { wecomStreamClip, WeComStreamReply } from './wecom-stream-reply'

const OK = { headers: { req_id: '' }, errcode: 0 }

function setup(limits: NonNullable<ConstructorParameters<typeof WeComStreamReply>[0]['limits']>) {
  let now = 0
  const reply = vi.fn(async (_reqId: string, _body: unknown) => OK)
  const expired = vi.fn()
  const streams = new WeComStreamReply({
    reply,
    now: () => now,
    limits,
    onExpired: expired
  })
  const bodies = (reqId: string) =>
    reply.mock.calls
      .filter(([id]) => id === reqId)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test reads only stream fields its own mock wrote.
      .map(([, body]) => body as { stream: { content: string; finish: boolean; id: string } })
  return { streams, reply, expired, bodies, advance: (ms: number) => (now += ms) }
}

describe('WeComStreamReply', () => {
  it('opens with the folded thinking state, replaces the whole text, and ends once', async () => {
    vi.useFakeTimers()
    try {
      const { streams, bodies } = setup({ streamStopMs: 300_000, streamUpdateMinMs: 1_000 })
      await streams.open('cb_1')
      expect(bodies('cb_1')[0]?.stream).toMatchObject({
        content: WECOM_TEXT.holding,
        finish: false
      })

      // A second change inside the throttle window replaces the first before it is sent.
      vi.setSystemTime(0)
      streams.setThink('cb_1', 'Working')
      await vi.advanceTimersByTimeAsync(1_000)
      streams.setThink('cb_1', 'Working more')
      await vi.advanceTimersByTimeAsync(1_000)
      const frames = bodies('cb_1')
      expect(frames.map((f) => f.stream.content)).toEqual([
        WECOM_TEXT.holding,
        '<think>Working</think>',
        '<think>Working more</think>'
      ])
      expect(new Set(frames.map((f) => f.stream.id)).size).toBe(1)

      expect(await streams.finish('cb_1', 'Done')).toBe(true)
      expect(bodies('cb_1').at(-1)?.stream).toMatchObject({
        content: '<think>Working more</think>\n\nDone',
        finish: true
      })
      expect(await streams.finish('cb_1', 'again')).toBe(false)
      expect(streams.update('cb_1', 'late')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps exactly one think block when the answer itself carries tags', async () => {
    const { streams, bodies } = setup({ streamStopMs: 300_000, streamUpdateMinMs: 1_000 })
    await streams.open('cb_1')
    streams.setThink('cb_1', 'Reading a file')
    await streams.finish('cb_1', '<think>nope</think>Answer</think>')
    expect(
      bodies('cb_1')
        .at(-1)
        ?.stream.content.match(/<think>/g)
    ).toHaveLength(1)
    expect(bodies('cb_1').at(-1)?.stream.content).toContain('Answer')
  })

  it('lets a long answer win the frame instead of losing its tail to the think block', async () => {
    const { streams, bodies } = setup({
      streamStopMs: 300_000,
      streamUpdateMinMs: 1_000,
      streamContentMaxBytes: 80
    })
    await streams.open('cb_1')
    streams.setThink('cb_1', 'Reading a file')
    const answer = 'x'.repeat(79)
    await streams.finish('cb_1', answer)
    expect(bodies('cb_1').at(-1)?.stream.content).toBe(answer)
  })

  it('ends the stream before WeCom limit and tells so later text goes out as a new message', async () => {
    vi.useFakeTimers()
    try {
      const { streams, expired, bodies } = setup({
        streamStopMs: 300_000,
        streamUpdateMinMs: 1_000
      })
      await streams.open('cb_1')
      await vi.advanceTimersByTimeAsync(300_000)
      expect(expired).toHaveBeenCalledWith('cb_1')
      expect(bodies('cb_1').at(-1)?.stream).toMatchObject({ finish: true })
      expect(bodies('cb_1').at(-1)?.stream.content).toContain(wecomReplyText('closing'))
      expect(streams.isOpen('cb_1')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up the stream when WeCom refuses a frame', async () => {
    const { streams, reply } = setup({ streamStopMs: 300_000, streamUpdateMinMs: 1_000 })
    reply.mockResolvedValueOnce({ headers: { req_id: '' }, errcode: 1 })
    await expect(streams.open('cb_1')).rejects.toThrow('wecom_stream_refused_1')
    expect(streams.isOpen('cb_1')).toBe(false)
  })

  it('coalesces progress behind an in-flight frame without losing the newest update', async () => {
    let release: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const reply = vi.fn(async (_reqId: string, _body: unknown) => {
      if (reply.mock.calls.length === 2) {
        await gate
      }
      return OK
    })
    const streams = new WeComStreamReply({
      reply,
      now: Date.now,
      limits: { streamStopMs: 300_000, streamUpdateMinMs: 5 }
    })
    await streams.open('cb_1')
    streams.setThink('cb_1', 'A')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(reply).toHaveBeenCalledTimes(2)
    streams.setThink('cb_1', 'B')
    streams.setThink('cb_1', 'C')
    expect(reply).toHaveBeenCalledTimes(2)
    release!()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(reply.mock.calls.map(([, body]) => body)).toMatchObject([
      { stream: { content: WECOM_TEXT.holding, finish: false } },
      { stream: { content: '<think>A</think>', finish: false } },
      { stream: { content: '<think>C</think>', finish: false } }
    ])
  })

  it('closes the slot when a background send fails', async () => {
    vi.useFakeTimers()
    try {
      const reply = vi.fn(async () => {
        if (reply.mock.calls.length > 1) {
          throw new Error('wecom_disconnected')
        }
        return OK
      })
      const streams = new WeComStreamReply({
        reply,
        now: () => 0,
        limits: { streamStopMs: 300_000, streamUpdateMinMs: 0 }
      })
      await streams.open('cb_1')
      streams.setThink('cb_1', 'Working')
      await vi.advanceTimersByTimeAsync(0)
      expect(streams.isOpen('cb_1')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the newest whole characters when the text is over the frame limit', () => {
    // 62 bytes in all: the newest 21 keep seven whole characters and drop the rest.
    const cjk = '企'.repeat(10)
    const clipped = wecomStreamClip(`a${cjk}b${cjk}`, 23)
    expect(utf8Bytes(clipped)).toBeLessThanOrEqual(23)
    expect(clipped).toBe('企'.repeat(7))
    const emoji = '😀'
    // A character is never cut: the emoji is taken whole with room for one letter.
    expect(wecomStreamClip(`${'x'.repeat(10)}${emoji}`, 5)).toBe(`x${emoji}`)
  })
})
