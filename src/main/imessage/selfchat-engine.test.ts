import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { disconnect, openIMessageState } from './imessage-state'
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

it('posts requestless reports after 7-day request prune, reconciles echoes without pausing, and clears them on disconnect', async () => {
  const { reader, writer, add } = fixture()
  const DAY = 86_400_000
  let now = start
  add('initial ask', 1, now)
  add('initial ask', 0, now + 50)
  expect(readSelfChat(reader, now, '[Scout]').requests).toHaveLength(1)

  // Report sent 1s before the initial request crosses the 7-day retention window.
  now += 7 * DAY - 1_000
  const nearExpiryText = '[Scout] Late worker report near expiry'
  expect(
    await attemptReply(
      reader,
      { id: 'answer:report:near-expiry', text: nearExpiryText },
      async () => {},
      now,
      32
    )
  ).toBe('submitted')

  // Unlinked traffic in another chat moves the cursor past the 7-day line and prunes observed/request.
  now += 2_000
  const unlinked = add('other chat chatter', 0, now)
  writer.prepare('UPDATE chat_message_join SET chat_id=99 WHERE message_id=?').run(unlinked)
  readSelfChat(reader, now, '[Scout]')
  expect(reader.state.prepare('SELECT count(*) AS n FROM request').get()?.n).toBe(0)
  expect(reader.state.prepare('SELECT count(*) AS n FROM attempt').get()?.n).toBe(1)

  // The report's echo arrives after its old request was pruned: must reconcile, never pause.
  add(nearExpiryText, 1, now + 100)
  add(nearExpiryText, 0, now + 150)
  const echoScan = readSelfChat(reader, now + 200, '[Scout]')
  expect(echoScan.echoes).toBe(2)
  expect(reader.state.prepare('SELECT paused FROM checkpoint').get()?.paused).toBe(0)

  // A brand-new requestless report sent after 8+ days (0 request rows) submits immediately.
  now += DAY
  expect(
    await attemptReply(
      reader,
      { id: 'answer:report:after-8d', text: '[Scout] Report after 8 days' },
      async () => {},
      now,
      32
    )
  ).toBe('submitted')
  // Explicitly empty request id is still rejected.
  expect(
    await attemptReply(
      reader,
      { id: 'answer:empty-req', request: '', text: '[Scout] Should reject' },
      async () => {},
      now + 3_000,
      32
    )
  ).toBe('unknown-request')

  // Disconnect clears requestless attempts too (no longer relying on observed cascade).
  disconnect(reader.state, reader.connection, reader.target)
  expect(reader.state.prepare('SELECT count(*) AS n FROM attempt').get()?.n).toBe(0)
})

it('migrates legacy NOT NULL attempt table while preserving existing rows and allowing requestless reports', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'imessage-old-attempt-'))
  try {
    const dbPath = join(dir, 'imessage', 'state.sqlite')
    const initial = openIMessageState(dir)
    initial.close()

    // Rebuild attempt table with the pre-step-5 NOT NULL ON DELETE CASCADE schema and seed a legacy row.
    const legacy = new SyncDatabase(dbPath)
    const { reader } = fixture()
    const legacyRow = reader.state.prepare('SELECT * FROM connection').get()!
    const cpRow = reader.state.prepare('SELECT * FROM checkpoint').get()!
    legacy.exec(`PRAGMA foreign_keys = OFF;
      DROP TABLE attempt;
      CREATE TABLE attempt (
        reply TEXT PRIMARY KEY, request TEXT NOT NULL REFERENCES request(key) ON DELETE CASCADE,
        digest TEXT NOT NULL, sent INTEGER NOT NULL, outgoing TEXT, incoming TEXT
      ) STRICT;`)
    legacy
      .prepare('INSERT INTO connection VALUES (1, ?, ?, ?)')
      .run(legacyRow.generation, legacyRow.secret, legacyRow.target)
    legacy
      .prepare('INSERT INTO checkpoint VALUES (?, ?, ?, ?, ?, 0)')
      .run(cpRow.generation, cpRow.file, cpRow.baseline, cpRow.cursor, cpRow.connected)
    legacy
      .prepare('INSERT INTO observed VALUES (?, ?, ?, ?)')
      .run('req-old-1', legacyRow.generation, 1, start)
    legacy
      .prepare('INSERT INTO request VALUES (?, ?, 1, ?, NULL)')
      .run('req-old-1', 'digest-req', start)
    legacy
      .prepare('INSERT INTO attempt VALUES (?, ?, ?, ?, NULL, NULL)')
      .run('reply-old-1', 'req-old-1', 'digest-old-reply', start)
    legacy.close()

    const migrated = openIMessageState(dir)
    try {
      const migratedReader = { ...reader, state: migrated }
      // Old attempt row is preserved and still blocks duplicate reply ids.
      expect(
        await attemptReply(
          migratedReader,
          { id: 'reply-old-1', request: 'req-old-1', text: '[Scout] Duplicate' },
          async () => {},
          start + 5_000,
          32
        )
      ).toBe('already-attempted')
      // New requestless report succeeds on the migrated table.
      expect(
        await attemptReply(
          migratedReader,
          { id: 'answer:report:post-migrate', text: '[Scout] Post-migration report' },
          async () => {},
          start + 10_000,
          32
        )
      ).toBe('submitted')
    } finally {
      migrated.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
