import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { openIMessageState } from './imessage-state'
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

it.each(['ABab', 'AabB', 'AbaB', 'baBA'])(
  'answers two photos with one caption once each, rows in order %s',
  (order) => {
    const { reader, addPhoto, restart } = fixture()
    const turns: string[] = []
    // Upper case is the outgoing copy; the incoming one was measured 1295 ms earlier.
    const dates: Record<string, number> = { A: 1295, a: 0, B: 5295, b: 4000 }
    for (const copy of order) {
      addPhoto('\ufffcwhat is this?', copy === copy.toUpperCase() ? 1 : 0, start + dates[copy])
      const batch = readSelfChat(reader, start + 6000, '[Scout]')
      turns.push(...batch.requests.map((row) => row.text))
      restart()
    }
    expect(turns).toEqual(['what is this?', 'what is this?'])
  }
)

it('answers two photos with one caption once each when their uploads differ', () => {
  const { reader, addPhoto } = fixture()
  addPhoto('\ufffcwhat is this?', 0, start)
  addPhoto('\ufffcwhat is this?', 0, start + 40_000)
  addPhoto('\ufffcwhat is this?', 1, start + 45_000)
  addPhoto('\ufffcwhat is this?', 1, start + 61_000)
  expect(readSelfChat(reader, start + 62_000, '[Scout]').requests).toHaveLength(2)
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
