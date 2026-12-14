import { expect, it, vi } from 'vitest'
import { fixture, rich, start } from './self-chat.test-fixture'
import { attemptReply, readSelfChat, type Send } from './selfchat-engine'

vi.mock('./imessage-switch', () => ({ requireIMessageHost: () => {} }))

function replay() {
  const { reader, add, restart } = fixture()
  const turns: string[] = []
  const replies: string[] = []
  let now = start
  let rows = 0
  let echoes = 0
  function poll() {
    const batch = readSelfChat(reader, now, '[Scout]')
    rows += batch.accepted
    echoes += batch.echoes
    for (const row of batch.requests) {
      turns.push(row.text)
    }
    return batch.requests.map((row) => row.key)
  }
  function advance(ms: number) {
    now += ms
  }
  function pair(prompt: string, first = 1) {
    add(prompt, first, now)
    add(prompt, 1 - first, now + 58)
  }
  async function reply(request: string, text: string, reflect: (text: string) => void, cap = 32) {
    const send: Send = async (_, body) => {
      replies.push(body)
      reflect(body)
    }
    return attemptReply(reader, { id: request, request, text }, send, now, cap)
  }
  async function turn(prompt: string, answer: string, first = 1, echo: string | Buffer = answer) {
    pair(prompt, first)
    const [key] = poll()
    expect(
      await reply(key, answer, (body) => {
        add(body, 1, now)
        add(echo, 0, now + 50)
        poll()
      })
    ).toBe('submitted')
  }
  return {
    turn,
    reply,
    pair,
    poll,
    advance,
    restart,
    add,
    counts: () => ({ turns, replies, rows, echoes })
  }
}

it.each([
  ['[Scout] hi', rich('\ufffd[Scout] hi'), 1],
  ['Café', 'Cafe\u0301', 1],
  ['no prefix', 'no prefix', 0]
] as const)('consumes both directions once for %s', async (answer, echo, first) => {
  const r = replay()
  await r.turn('question', answer, first, echo)
  expect(r.counts()).toEqual({ turns: ['question'], replies: [answer], rows: 4, echoes: 2 })
})

it('releases consumed OK slots for genuine repeats across restart', async () => {
  const r = replay()
  for (let i = 0; i < 3; i++) {
    await r.turn('status', 'OK')
    r.advance(15000)
    r.restart()
  }
  await r.turn('OK', 'done')
  expect(r.counts()).toEqual({
    turns: ['status', 'status', 'status', 'OK'],
    replies: ['OK', 'OK', 'OK', 'done'],
    rows: 16,
    echoes: 8
  })
})

it.each([false, true])(
  'recovers with a delayed echo and no resend, mid-echo restart = %s',
  async (mid) => {
    const r = replay()
    r.add('question', 1, start)
    const [key] = r.poll()
    await r.reply(key, 'answer', (body) => {
      if (mid) {
        r.add(body, 1, start + 412)
        r.poll()
      }
    })
    r.restart()
    r.advance(6500)
    expect(await r.reply(key, 'answer', () => {})).toBe('already-attempted')
    if (!mid) {
      r.add('answer', 1, start + 412)
    }
    r.add('question', 0, start + 58)
    r.add('answer', 0, start + 470)
    r.poll()
    await r.turn('next', 'done')
    expect(r.counts()).toEqual({
      turns: ['question', 'next'],
      replies: ['answer', 'done'],
      rows: 8,
      echoes: 4
    })
  }
)

it('drains eight rapid requests without admitting a recursive turn', async () => {
  const r = replay()
  const prompts = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  for (const text of prompts) {
    r.pair(text)
  }
  const keys = r.poll()
  for (const [index, key] of keys.entries()) {
    if (index === 1) {
      expect(await r.reply(key, 'too soon', () => {})).toBe('deferred')
    }
    r.advance(2000)
    expect(await r.reply(key, String(index), (body) => r.pair(body))).toBe('submitted')
    r.poll()
  }
  expect(r.counts()).toEqual({
    turns: prompts,
    replies: ['0', '1', '2', '3', '4', '5', '6', '7'],
    rows: 32,
    echoes: 16
  })
})

it('pauses durably when a companion could match either of two identical rows', () => {
  const r = replay()
  r.add('same', 1, start)
  r.add('same', 1, start + 10)
  expect(r.poll()).toHaveLength(2)
  r.add('same', 0, start + 50)
  expect(r.poll).toThrow('IMESSAGE_PAUSED')
  r.restart()
  expect(r.poll).toThrow('IMESSAGE_PAUSED')
})

it('reserves before invocation and pauses on uncertain delivery', async () => {
  const r = replay()
  r.pair('first')
  r.pair('second')
  const [first, second] = r.poll()
  expect(
    await r.reply(first, 'answer', () => {
      throw new Error('timeout')
    })
  ).toBe('unknown')
  r.restart()
  r.advance(3000)
  expect(await r.reply(second, 'answer', () => {})).toBe('paused')
  expect(r.counts().replies).toEqual(['answer'])
})

it('keeps the single-send cap across restart and expiry of retained rows', async () => {
  const r = replay()
  r.add('one')
  const [key] = r.poll()
  expect(await r.reply(key, 'result', (body) => r.pair(body), 1)).toBe('submitted')
  r.poll()
  r.advance(8 * 86400000)
  r.restart()
  r.pair('two')
  const [next] = r.poll()
  expect(await r.reply(next, 'another', () => {}, 1)).toBe('exhausted')
})

it('pauses when a new OK could be mistaken for a missing reflection', async () => {
  const r = replay()
  r.pair('first')
  const [key] = r.poll()
  await r.reply(key, 'OK', (body) => r.add(body, 1, start))
  r.poll()
  r.restart()
  r.advance(15000)
  r.add('OK', 0, start + 15000)
  expect(r.poll).toThrow('IMESSAGE_PAUSED')
})

it('suppresses unprefixed echoes created 61.5 seconds after reservation across restart', async () => {
  const r = replay()
  r.pair('question')
  const [key] = r.poll()
  expect(await r.reply(key, 'answer', () => {})).toBe('submitted')
  r.restart()
  r.advance(61_500)
  r.pair('answer')
  expect(r.poll()).toEqual([])
  expect(r.counts()).toEqual({ turns: ['question'], replies: ['answer'], rows: 4, echoes: 2 })
})

it.each([4 * 60_000, 9 * 86400_000])(
  'releases missed echoes for a genuine repeat after %i ms offline',
  async (offline) => {
    const r = replay()
    r.pair('question')
    const [key] = r.poll()
    expect(await r.reply(key, 'OK', (body) => r.pair(body))).toBe('submitted')
    r.advance(offline)
    r.restart()
    expect(r.poll()).toEqual([])
    r.pair('OK')
    const [next] = r.poll()
    const recovered = offline === 4 * 60_000 ? 2 : 0
    expect(r.counts()).toEqual({
      turns: ['question', 'OK'],
      replies: ['OK'],
      rows: 4 + recovered,
      echoes: recovered
    })
    expect(await r.reply(next, 'OK', (body) => r.pair(body))).toBe('submitted')
    expect(r.poll()).toEqual([])
    expect(r.counts().echoes).toBe(2 + recovered)
  }
)

it('delivers a report reply even after all retained request rows prune past 7 days', async () => {
  const { reader, add } = fixture()
  let now = start
  add('initial ask', 1, now)
  add('initial ask', 0, now + 50)
  readSelfChat(reader, now, '[Scout]')
  now += 8 * 86400_000
  reader.state.prepare('DELETE FROM observed WHERE created < ?').run(now - 7 * 86400_000)
  expect(reader.state.prepare('SELECT count(*) AS n FROM request').get()?.n).toBe(0)

  const sent: string[] = []
  const send: Send = async (_, text) => {
    sent.push(text)
    add(text, 1, now)
    add(text, 0, now + 50)
  }
  expect(
    await attemptReply(
      reader,
      { id: 'answer:report:1', request: 'missing', text: 'nope' },
      send,
      now,
      32
    )
  ).toBe('unknown-request')
  expect(
    await attemptReply(
      reader,
      { id: 'answer:report:1', text: '[Scout] Worker done' },
      send,
      now,
      32
    )
  ).toBe('submitted')
  expect(
    await attemptReply(
      reader,
      { id: 'answer:report:1', text: '[Scout] Worker done' },
      send,
      now,
      32
    )
  ).toBe('already-attempted')
  expect(sent).toEqual(['[Scout] Worker done'])
  expect(readSelfChat(reader, now + 100, '[Scout]').requests).toEqual([])
})
