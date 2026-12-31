import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chat } from '../../../codex/structured/threads/codex-thread-catch-up-contract-test-fixture'
import { readTestJournalItems } from '../chat-reads/journal-observation.test-support'
import {
  importLegacyTranscriptIntoJournal,
  prepareLegacyTranscriptImport
} from './journal-legacy-import'

const TARGET_REPLY_BYTES = 37_380
const FINAL_CITATION = ' [citation: final-source-§9]'
const MULTILINGUAL_UNIT = '日本語の解説と引用 — café naïve 🚀\n'

function buildMultilingualText(targetBytes: number, suffix = FINAL_CITATION): string {
  const unitBytes = Buffer.byteLength(MULTILINGUAL_UNIT, 'utf8')
  const suffixBytes = Buffer.byteLength(suffix, 'utf8')
  const bodyBytes = targetBytes - suffixBytes
  const fullUnits = Math.floor(bodyBytes / unitBytes)
  const remainder = bodyBytes - fullUnits * unitBytes
  const text = `${MULTILINGUAL_UNIT.repeat(fullUnits)}${'a'.repeat(remainder)}${suffix}`
  if (Buffer.byteLength(text, 'utf8') !== targetBytes) {
    throw new Error(`Expected ${targetBytes} bytes, got ${Buffer.byteLength(text, 'utf8')}`)
  }
  return text
}

let tempDir: string | undefined
afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true })
    tempDir = undefined
  }
})

describe('legacy import assistant text bounds', () => {
  it('keeps a 37,380-byte multilingual assistant reply whole in paginated Codex import while bounding user text', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'orca-import-text-codex-'))
    const sessionsDir = join(tempDir, 'sessions')
    await mkdir(sessionsDir)
    const sessionId = '01a17c81-30d1-72f0-b84e-002ddfe6fd99'
    const assistantReply = buildMultilingualText(TARGET_REPLY_BYTES)
    const oversizedUserPrompt = `${'u'.repeat(24 * 1024)} USER_END`
    const records = [
      {
        timestamp: '2026-10-27T00:00:00.000Z',
        ordinal: 0,
        type: 'session_meta',
        payload: { id: sessionId, history_mode: 'paginated' }
      },
      {
        timestamp: '2026-10-27T00:00:01.000Z',
        ordinal: 1,
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          thread_id: sessionId,
          turn_id: 'turn-0',
          completed_at_ms: 1,
          item: {
            type: 'UserMessage',
            id: 'user-0',
            content: [{ type: 'text', text: oversizedUserPrompt }]
          }
        }
      },
      {
        timestamp: '2026-10-27T00:00:02.000Z',
        ordinal: 2,
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          thread_id: sessionId,
          turn_id: 'turn-0',
          completed_at_ms: 2,
          item: {
            type: 'AgentMessage',
            id: 'answer-0',
            content: [{ type: 'Text', text: assistantReply }]
          }
        }
      }
    ]
    const filePath = join(sessionsDir, `rollout-2026-10-27T00-00-00-${sessionId}.jsonl`)
    await writeFile(filePath, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`)

    const c = await chat({ now: 1_800_000_000_000 })
    const imported = await importLegacyTranscriptIntoJournal({
      journal: c.journal,
      agent: 'codex',
      sessionId,
      fence: 1,
      options: { filePath, codexSessionsDirs: [sessionsDir] }
    })
    expect(imported.ok).toBe(true)

    const rows = await readTestJournalItems(c.journal)
    const userMsg = rows.find((r) => r.body.kind === 'message' && r.body.role === 'user')
    const assistantMsg = rows.find((r) => r.body.kind === 'message' && r.body.role === 'assistant')

    expect(assistantMsg?.body.kind).toBe('message')
    if (assistantMsg?.body.kind === 'message') {
      const block = assistantMsg.body.blocks[0]
      expect(block?.type).toBe('text')
      if (block?.type === 'text') {
        expect(Buffer.byteLength(block.text, 'utf8')).toBe(TARGET_REPLY_BYTES)
        expect(block.text).toBe(assistantReply)
        expect(block.text.endsWith(FINAL_CITATION)).toBe(true)
        expect(block.text).not.toContain('[Orca: output truncated —')
      }
    }

    expect(userMsg?.body.kind).toBe('message')
    if (userMsg?.body.kind === 'message') {
      const block = userMsg.body.blocks[0]
      expect(block?.type).toBe('text')
      if (block?.type === 'text') {
        expect(block.text).toContain('[Orca: output truncated —')
        expect(block.text).not.toContain('USER_END')
      }
    }
  })

  it('preserves prior journal state on write failure at the import boundary and recovers with whole text on retry', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'orca-import-text-fail-'))
    const sessionId = '00000000-0000-4000-8000-000000000149'
    const filePath = join(tempDir, `${sessionId}.jsonl`)
    const assistantReply = buildMultilingualText(TARGET_REPLY_BYTES)
    const rows = [
      {
        uuid: 'u1',
        sessionId,
        timestamp: '2026-01-01T00:00:00.000Z',
        isSidechain: false,
        type: 'user',
        message: { role: 'user', content: 'question' }
      },
      {
        uuid: 'a1',
        sessionId,
        timestamp: '2026-01-01T00:00:01.000Z',
        isSidechain: false,
        type: 'assistant',
        message: {
          id: 'm1',
          role: 'assistant',
          content: [{ type: 'text', text: assistantReply }]
        }
      }
    ]
    await writeFile(filePath, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`)

    const prepared = await prepareLegacyTranscriptImport({
      agent: 'claude',
      sessionId,
      options: { filePath }
    })
    expect(prepared.ok).toBe(true)

    const c = await chat({ now: 1_800_000_000_000 })
    const initialEpoch = c.journal.cursor().epoch
    const failingJournal = Object.assign(
      Object.create(Object.getPrototypeOf(c.journal)),
      c.journal,
      {
        write: async () => {
          throw new Error('simulated disk full on epoch-replace')
        }
      }
    )

    await expect(
      importLegacyTranscriptIntoJournal({
        journal: failingJournal,
        agent: 'claude',
        sessionId,
        fence: 1,
        options: { filePath }
      })
    ).rejects.toThrow('simulated disk full on epoch-replace')
    expect(c.journal.cursor().epoch).toBe(initialEpoch)
    expect(await readTestJournalItems(c.journal)).toEqual([])

    const retried = await importLegacyTranscriptIntoJournal({
      journal: c.journal,
      agent: 'claude',
      sessionId,
      fence: 1,
      options: { filePath }
    })
    expect(retried.ok).toBe(true)
    const stored = await readTestJournalItems(c.journal)
    const assistantRow = stored.find(
      (row) => row.body.kind === 'message' && row.body.role === 'assistant'
    )
    expect(assistantRow?.body).toEqual({
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: assistantReply }]
    })
  })
})
