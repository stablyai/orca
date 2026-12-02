import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  JCODE_IMPORT_TOO_LARGE,
  JCODE_JOURNAL_CORRUPT,
  mergeJcodeJournalMessages
} from './journal-jcode-replay'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'

let dir = ''
const snapshotPath = () => join(dir, 'session_test.json')
const journalPath = () => join(dir, 'session_test.journal.jsonl')

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jcode-replay-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const merge = (messages: unknown[], retainedBytes = 1024 * 1024) =>
  mergeJcodeJournalMessages(snapshotPath(), messages, retainedBytes, undefined)

describe('jcode journal replay', () => {
  it('keeps the snapshot when there is no journal', async () => {
    const snapshot = [{ id: 'one', role: 'user' }]

    await expect(merge(snapshot)).resolves.toEqual({ ok: true, messages: snapshot })
  })

  it('applies appends in order and skips messages the snapshot already has', async () => {
    await writeFile(
      journalPath(),
      [
        JSON.stringify({
          append_messages: [
            { id: 'one', role: 'assistant', content: [] },
            { id: 'two', role: 'user', content: [] }
          ]
        }),
        JSON.stringify({ append_messages: [{ id: 'three', role: 'assistant', content: [] }] })
      ].join('\n')
    )

    const merged = await merge([{ id: 'one', role: 'user' }])
    expect(merged.ok).toBe(true)
    if (!merged.ok) {
      return
    }
    expect(merged.messages.map((message) => extractString(asRecord(message)?.id))).toEqual([
      'one',
      'two',
      'three'
    ])
  })

  it('skips a partial trailing journal line but keeps earlier appends', async () => {
    await writeFile(
      journalPath(),
      `${JSON.stringify({ append_messages: [{ id: 'kept', role: 'user' }] })}\n{"append_messa`
    )

    const merged = await merge([])
    expect(merged.ok).toBe(true)
    if (!merged.ok) {
      return
    }
    expect(merged.messages).toEqual([{ id: 'kept', role: 'user' }])
  })

  it('refuses a malformed complete record instead of importing past it', async () => {
    await writeFile(
      journalPath(),
      [
        JSON.stringify({ append_messages: [{ id: 'first', role: 'user' }] }),
        'not json',
        JSON.stringify({ append_messages: [{ id: 'third', role: 'assistant' }] })
      ].join('\n')
    )

    await expect(merge([])).resolves.toEqual({
      ok: false,
      error: JCODE_JOURNAL_CORRUPT
    })
  })

  it('refuses a journal larger than the retained-history budget', async () => {
    await writeFile(journalPath(), '')

    await truncate(journalPath(), 32)

    await expect(mergeJcodeJournalMessages(snapshotPath(), [], 16, undefined)).resolves.toEqual({
      ok: false,
      error: JCODE_IMPORT_TOO_LARGE
    })
  })

  it('stops when the caller aborts', async () => {
    await writeFile(
      journalPath(),
      `${JSON.stringify({ append_messages: [{ id: 'one', role: 'user' }] })}\n`
    )
    const controller = new AbortController()
    controller.abort()

    await expect(
      mergeJcodeJournalMessages(snapshotPath(), [], 1024, controller.signal)
    ).rejects.toThrow()
  })
})
