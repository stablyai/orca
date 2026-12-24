import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from '../../sqlite/sync-database'
import { message, messageFixture, target } from './journal-sql-message.test-fixture'
import {
  readJournalDomainClientForms,
  readJournalDomainItemDetail
} from './journal-domain-item-presentation'
import { openJournalDomainDatabase } from './database/journal-domain-database'
import { runJournalTransaction } from './database/journal-database'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { setJournalTextTailWrites } from './journal-text-tail-writes'
import { createProviderTimelineAssembler } from '../agent-session-timeline/provider-timeline-assembler'
import type { ProviderTimelineSink } from '../agent-session-timeline/provider-timeline-plan'
import type { JournalWriterStep } from './writing/journal-writer-step'

const ITEM = 'orca:assistant'
const dirs: string[] = []
afterEach(() => {
  setJournalTextTailWrites(true)
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function store() {
  const dir = mkdtempSync(join(tmpdir(), 'text-tail-'))
  dirs.push(dir)
  return join(dir, 'journal.db')
}

function tailRows(db: Database.Database): number {
  return Number(db.prepare('SELECT count(1) AS n FROM journal_text_tail').get()!.n)
}

function folded(db: Database.Database): string {
  return String(
    db
      .prepare(`SELECT json_extract(payload_json,'$.body.blocks[0].text') AS text FROM journal_items
        WHERE item_id=?`)
      .get(ITEM)!.text
  )
}

function readText(db: Database.Database) {
  const detail = readJournalDomainItemDetail(db, target, ITEM)!
  const client = readJournalDomainClientForms(db, target, [ITEM]).get(ITEM)!
  const text = (item: typeof detail) => (item.body.kind === 'message' ? item.body.blocks : [])
  return { detail: text(detail), client: text(client.item), revision: detail.revision }
}

it('saves only appended text, reads it whole, and folds at the size bound, a rewrite and item end', async () => {
  const path = store()
  const db = new Database(path)
  const { commit, commitCommands, command } = messageFixture(db)
  let text = ''
  let mostTailRows = 0
  for (let save = 1; save <= 40; save++) {
    text += `line ${save} ${'é'.repeat(save)}\n`
    await commit(message(text))
    const read = readText(db)
    expect(read.detail).toEqual([{ type: 'text', text }])
    expect(read.client).toEqual([{ type: 'text', text }])
    expect(read.revision).toBe(save)
    // Geometric folds keep the folded text at least half of the saved text.
    expect(folded(db).length * 2).toBeGreaterThanOrEqual(text.length)
    mostTailRows = Math.max(mostTailRows, tailRows(db))
  }
  expect(mostTailRows).toBeGreaterThan(3)

  // Text that no longer extends the saved text is written whole.
  text = `rewritten ${text}`
  await commit(message(text))
  expect(tailRows(db)).toBe(0)
  expect(folded(db)).toBe(text)

  text += 'more'
  await commit(message(text))
  expect(tailRows(db)).toBe(1)
  await commitCommands([
    {
      ...command([message(text)]),
      operation: {
        kind: 'steps',
        steps: [
          {
            kind: 'resolved-item',
            resolution: {
              kind: 'text-snapshot',
              identity: message(text).identity,
              body: message(text).body,
              final: true
            },
            options: message(text).options,
            reservedBytes: 2 * text.length + 4096
          }
        ]
      }
    }
  ])
  expect(tailRows(db)).toBe(0)
  expect(folded(db)).toBe(text)

  // A stream that ends without a last save folds when its turn finishes; a thread-scoped one
  // that outlives the turn keeps its tail.
  text += ' and after'
  await commit(message(text))
  const turn = (state: 'running' | 'completed') => ({
    itemId: 'turn',
    revision: state === 'running' ? 1 : 2,
    sequence: 1,
    observedAt: 1,
    body: { kind: 'turn' as const, turnId: 'turn', state }
  })
  const writeTurn = (state: 'running' | 'completed') =>
    runJournalTransaction(db, () =>
      writeJournalDomainCurrentItem(db, target, { item: turn(state), hidden: false, ownerFence: 1 })
    )
  writeTurn('running')
  const reply = (body: string) => {
    const step = message(body, 'turn-reply')
    return {
      ...step,
      options: { ...step.options, turnScope: { kind: 'turn' as const, turnItemId: 'turn' } }
    }
  }
  let replyText = 'reply '.repeat(100)
  await commit(reply(replyText))
  replyText += 'more'
  await commit(reply(replyText))
  expect(tailRows(db)).toBe(2)
  writeTurn('completed')
  expect(tailRows(db)).toBe(1)
  expect(folded(db)).not.toBe(text)
  expect(
    db
      .prepare(`SELECT json_extract(payload_json,'$.body.blocks[0].text') AS text FROM journal_items
        WHERE item_id='orca:turn-reply'`)
      .get()!.text
  ).toBe(replyText)
  expect(readText(db).detail).toEqual([{ type: 'text', text }])
  db.close()
})

it('a crash keeps every save; the next open folds it, even with writes off, and older rewrites drop it', async () => {
  const path = store()
  const db = new Database(path)
  const { commit } = messageFixture(db)
  let text = 'start '.repeat(100)
  await commit(message(text))
  for (let save = 0; save < 5; save++) {
    text += `chunk ${save} `
    await commit(message(text))
  }
  expect(tailRows(db)).toBe(5)
  db.close()

  setJournalTextTailWrites(false)
  const opened = openJournalDomainDatabase(path)
  expect(tailRows(opened.db)).toBe(0)
  expect(folded(opened.db)).toBe(text)
  expect(readText(opened.db).detail).toEqual([{ type: 'text', text }])
  expect(readText(opened.db).revision).toBe(6)

  // A build without tails rewrites the payload from the folded text; its trigger drops the tail.
  opened.db
    .prepare(
      `INSERT INTO journal_text_tail(session_id,epoch,item_id,seq,text,saved_chars,folded_chars,saved_hash,skeleton)
        VALUES(?,?,?,99,'stale',0,0,'','')`
    )
    .run(target.sessionId, target.epoch, ITEM)
  opened.db.prepare(`UPDATE journal_items SET payload_json=payload_json WHERE item_id=?`).run(ITEM)
  expect(tailRows(opened.db)).toBe(0)
  opened.db
    .prepare(
      `INSERT INTO journal_text_tail(session_id,epoch,item_id,seq,text,saved_chars,folded_chars,saved_hash,skeleton)
        VALUES(?,?,?,99,'stale',0,0,'','')`
    )
    .run(target.sessionId, target.epoch, ITEM)
  opened.db.prepare(`DELETE FROM journal_items WHERE item_id=?`).run(ITEM)
  expect(tailRows(opened.db)).toBe(0)
  opened.db.close()
})

it('returns to complete payload writes when text-tail writes turn off mid-stream', async () => {
  const db = new Database(store())
  const { commit } = messageFixture(db)
  const first = 'before '.repeat(100)
  const streamed = `${first}tail `
  await commit(message(first))
  await commit(message(streamed))
  expect(tailRows(db)).toBe(1)

  setJournalTextTailWrites(false)
  const complete = `${streamed}after`
  await commit(message(complete))

  expect(tailRows(db)).toBe(0)
  expect(folded(db)).toBe(complete)
  expect(readText(db).detail).toEqual([{ type: 'text', text: complete }])
  db.close()
})

it('reads the same streamed text whether it was appended or written in the payload', async () => {
  const streamed = 'same text '.repeat(100)
  const finished = `${streamed}after`

  const appended = new Database(store())
  const appendedCommit = messageFixture(appended).commit
  await appendedCommit(message(streamed))
  await appendedCommit(message(finished))
  expect(tailRows(appended)).toBe(1)
  const appendedText = readText(appended)

  setJournalTextTailWrites(false)
  const rewritten = new Database(store())
  const rewrittenCommit = messageFixture(rewritten).commit
  await rewrittenCommit(message(streamed))
  await rewrittenCommit(message(finished))
  expect(tailRows(rewritten)).toBe(0)

  expect(readText(rewritten)).toEqual(appendedText)
  appended.close()
  rewritten.close()
})

it('a save that ends inside a character is never the base of an append', async () => {
  const db = new Database(store())
  const { commit } = messageFixture(db)
  const base = `${'x'.repeat(400)}${'y'.repeat(10)}`
  await commit(message('x'.repeat(400)))
  await commit(message(`${'x'.repeat(400)}yyyyy`))
  await commit(message(base))
  // A byte snapshot cut mid-emoji decodes to U+FFFD where the emoji's first half will be.
  const cut = new TextDecoder().decode(
    new TextEncoder().encode(`${base}😀`).subarray(0, base.length + 3)
  )
  await commit(message(cut))
  const text = `${base}😀 more`
  await commit(message(text))
  expect(readText(db).detail).toEqual([{ type: 'text', text }])
  db.close()
})

it('never appends onto a saved lone surrogate that reads back as U+FFFD', async () => {
  const db = new Database(store())
  const { commit } = messageFixture(db)
  const base = 'x'.repeat(400)
  await commit(message(`${base}\ud83d`))
  // SQLite reads the stored lone surrogate's three bytes back as three U+FFFD.
  const text = `${base}${'\uFFFD'.repeat(3)} more`
  await commit(message(text))
  expect(readText(db).detail).toEqual([{ type: 'text', text }])
  db.close()
})

it('opens a store whose tail table predates later columns, and keeps streaming into it', async () => {
  const path = store()
  const old = new Database(path)
  old.exec(`CREATE TABLE journal_text_tail (session_id TEXT NOT NULL, epoch TEXT NOT NULL,
    item_id TEXT NOT NULL, seq INTEGER NOT NULL, text TEXT NOT NULL,
    PRIMARY KEY(session_id, epoch, item_id, seq)) WITHOUT ROWID`)
  old.close()
  const db = new Database(path)
  const { commit } = messageFixture(db)
  let text = 'word '.repeat(100)
  for (let save = 0; save < 4; save++) {
    text += `more ${save} `
    await commit(message(text))
  }
  expect(tailRows(db)).toBeGreaterThan(0)
  expect(readText(db).detail).toEqual([{ type: 'text', text }])
  db.close()
})

function assemblerFixture(db: Database.Database) {
  const { commitCommands } = messageFixture(db)
  let writes = 0
  let stepCount = 0
  const queued: (() => Promise<void>)[] = []
  let running: Promise<void> = Promise.resolve()
  let paused = false
  const pump = () => {
    if (paused) {
      return
    }
    while (queued.length > 0) {
      const next = queued.shift()!
      running = running.then(next)
    }
  }
  const sink: ProviderTimelineSink = {
    tryAppendTransition(transition) {
      const steps: JournalWriterStep[] = []
      for (const step of transition.steps) {
        if (step.kind === 'item') {
          steps.push({
            kind: 'resolved-item',
            resolution: step.resolution,
            options: { fence: 1, ...step.options },
            reservedBytes: step.reservedBytes
          })
        }
      }
      if (steps.length > 0) {
        writes += 1
        stepCount += steps.length
        const savedAt = 100 + writes
        queued.push(async () => {
          const result = await commitCommands(
            [{ target, operation: { kind: 'steps', steps } }],
            savedAt
          )
          const outcome = result.outcomes[0]
          const committed = outcome?.committed ? outcome.value : undefined
          const outcomes = steps.map(() => ({ kind: 'committed' as const, wrote: true }))
          transition.onResolved?.(outcomes, {
            outcomes,
            ...(committed?.cursor ? { cursor: committed.cursor } : {})
          })
          transition.onPublished?.()
        })
      } else {
        queued.push(async () => {
          transition.onPublished?.()
        })
      }
      pump()
      return { accepted: true }
    }
  }
  const assembler = createProviderTimelineAssembler({
    sink,
    sessionId: target.sessionId,
    agent: 'codex',
    generation: 'g1',
    namespace: 'codex'
  })
  return {
    assembler,
    pause: () => {
      paused = true
    },
    resume: () => {
      paused = false
      pump()
    },
    drain: async () => {
      pump()
      await running
    },
    counts: () => ({ writes, steps: stepCount })
  }
}

it('folds tails when anonymous or thread-scoped streams end implicitly', async () => {
  const db = new Database(store())
  const { assembler, drain } = assemblerFixture(db)
  const first = 'hello '.repeat(100)
  const second = 'more tail'
  assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { stream: 'main' },
    text: first
  })
  assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { stream: 'main' },
    text: second
  })
  assembler.flush()
  await drain()
  expect(tailRows(db)).toBe(1)

  // Switching channel on an anonymous stream finishes the assistant item and must fold its tail.
  const reasoning = 'thinking '.repeat(80)
  assembler.apply({
    type: 'text.delta',
    channel: 'reasoning',
    item: { stream: 'main' },
    text: reasoning
  })
  await drain()
  expect(tailRows(db)).toBe(0)
  const stored = db
    .prepare(
      `SELECT json_extract(payload_json,'$.body.blocks[0].text') AS text FROM journal_items
       WHERE message_role='assistant'`
    )
    .get()!
  expect(stored.text).toBe(`${first}${second}`)

  // A thread-scoped stream still open at session.ended must also fold its tail.
  assembler.apply({
    type: 'text.delta',
    channel: 'reasoning',
    item: { stream: 'main' },
    text: ' extra'
  })
  assembler.flush()
  await drain()
  expect(tailRows(db)).toBe(1)
  assembler.apply({ type: 'session.ended', verdict: { state: 'interrupted' } })
  await drain()
  expect(tailRows(db)).toBe(0)
  const reasoningRow = db
    .prepare(
      `SELECT json_extract(payload_json,'$.body.blocks[0].text') AS text FROM journal_items
       WHERE message_role='reasoning'`
    )
    .get()!
  expect(reasoningRow.text).toBe(`${reasoning} extra`)
  db.close()
})

it('skips redundant close saves with text-tail writes off, while still folding pre-existing tails', async () => {
  setJournalTextTailWrites(false)
  const offDb = new Database(store())
  const off = assemblerFixture(offDb)
  const body = 'alpha '.repeat(100)
  off.assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { id: 'm1' },
    text: body
  })
  off.assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { id: 'm1' },
    text: 'beta'
  })
  off.assembler.flush()
  await off.drain()
  const beforeClose = off.counts().writes
  off.assembler.apply({ type: 'text.close', item: { id: 'm1' } })
  await off.drain()
  expect(off.counts().writes).toBe(beforeClose)
  expect(tailRows(offDb)).toBe(0)
  offDb.close()

  // Turning writes off mid-stream still folds a stream that already wrote a tail, not later streams.
  setJournalTextTailWrites(true)
  const midDb = new Database(store())
  const mid = assemblerFixture(midDb)
  mid.assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { id: 'm2' },
    text: body
  })
  mid.assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { id: 'm2' },
    text: 'tail'
  })
  mid.assembler.flush()
  await mid.drain()
  expect(tailRows(midDb)).toBe(1)

  setJournalTextTailWrites(false)
  mid.assembler.apply({ type: 'text.close', item: { id: 'm2' } })
  await mid.drain()
  expect(tailRows(midDb)).toBe(0)

  mid.assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { id: 'm3' },
    text: body
  })
  mid.assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { id: 'm3' },
    text: 'done'
  })
  mid.assembler.flush()
  await mid.drain()
  const beforeSecondClose = mid.counts().writes
  mid.assembler.apply({ type: 'text.close', item: { id: 'm3' } })
  await mid.drain()
  expect(mid.counts().writes).toBe(beforeSecondClose)
  midDb.close()
})

it('never appends a tail for a queued save admitted while disabled, even when closed before re-enable', async () => {
  setJournalTextTailWrites(false)
  const db = new Database(store())
  const { assembler, pause, resume, drain } = assemblerFixture(db)
  const base = 'alpha '.repeat(100)
  assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { id: 'm-race' },
    text: base
  })
  await drain()

  // Admit the second save and close while disabled, then re-enable before the writer drains it.
  pause()
  assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { id: 'm-race' },
    text: 'tail'
  })
  assembler.flush()
  assembler.apply({ type: 'text.close', item: { id: 'm-race' } })
  setJournalTextTailWrites(true)
  resume()
  await drain()

  expect(tailRows(db)).toBe(0)
  const row = db
    .prepare(
      `SELECT json_extract(payload_json,'$.body.blocks[0].text') AS text FROM journal_items
       WHERE message_role='assistant'`
    )
    .get()!
  expect(row.text).toBe(`${base}tail`)
  db.close()
})

it('skips a redundant close save after a mid-stream on-to-off flip folds the tail', async () => {
  setJournalTextTailWrites(true)
  const db = new Database(store())
  const { assembler, drain, counts } = assemblerFixture(db)
  const base = 'alpha '.repeat(100)
  assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { id: 'm-flip' },
    text: base
  })
  assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { id: 'm-flip' },
    text: 'tail'
  })
  assembler.flush()
  await drain()
  expect(tailRows(db)).toBe(1)

  setJournalTextTailWrites(false)
  assembler.apply({
    type: 'text.delta',
    channel: 'assistant',
    item: { id: 'm-flip' },
    text: 'after'
  })
  assembler.flush()
  await drain()
  expect(tailRows(db)).toBe(0)

  const beforeClose = counts().writes
  const revisionBeforeClose = Number(
    db.prepare(`SELECT revision FROM journal_items WHERE message_role='assistant'`).get()!.revision
  )
  assembler.apply({ type: 'text.close', item: { id: 'm-flip' } })
  await drain()

  expect(counts().writes).toBe(beforeClose)
  const row = db
    .prepare(
      `SELECT revision, json_extract(payload_json,'$.body.blocks[0].text') AS text
       FROM journal_items WHERE message_role='assistant'`
    )
    .get()!
  expect(Number(row.revision)).toBe(revisionBeforeClose)
  expect(row.text).toBe(`${base}tailafter`)
  db.close()
})

it('keeps Markdown and literal brackets intact across split reply colors and the final rewrite', async () => {
  const db = new Database(':memory:')
  try {
    const { commit } = messageFixture(db)
    const stamp = '[11:36:59 UTC] '
    const raw = '\x1b[38;5;242m[11:36:59 UTC] \x1b[0m'
    await commit(message('\x1b[38;5;'))
    await commit(message(raw.slice(0, -1)))
    expect(readText(db).client).toEqual([{ type: 'text', text: stamp }])
    await commit(message(`${raw}Hi!`))
    expect(readText(db).detail).toEqual([{ type: 'text', text: `${stamp}Hi!` }])
    const markdown = 'Hi! **中文** [链接](./docs) [0m [38;5;242m\n```js\n"\\x1b[0m"\n```'
    await commit(message(raw + markdown, 'assistant', 'item'))
    expect(folded(db)).toBe(stamp + markdown)
  } finally {
    db.close()
  }
})
