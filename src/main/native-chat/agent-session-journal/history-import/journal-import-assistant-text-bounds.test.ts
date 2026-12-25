import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chat } from '../../../codex/structured/threads/codex-thread-catch-up-contract-test-fixture'
import Database from '../../../sqlite/sync-database'
import { openCodeTranscriptDefaultDeps } from '../../transcript-history/opencode/transcript-opencode'
import { readOpenCodeTranscriptPage } from '../../transcript-history/opencode/transcript-opencode-sqlite-query'
import { readTestJournalItems } from '../chat-reads/journal-observation.test-support'
import {
  importLegacyTranscriptIntoJournal,
  LEGACY_IMPORT_BLOCK_LIMITS,
  prepareLegacyTranscriptImport
} from './journal-legacy-import'
import { createNewestItemWindow } from './journal-newest-item-window'
import { replacementItems } from './journal-replacement-items'
import { MAX_LEGACY_IMPORT_RETAINED_BYTES } from './journal-transcript-import-limits'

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

  it('keeps assistant text whole in replacementItems while bounding mixed tool blocks and user/system text', () => {
    const assistantReply = buildMultilingualText(TARGET_REPLY_BYTES)
    const oversizedToolOutput = `${'t'.repeat(24 * 1024)} TOOL_END`
    const oversizedToolInput = { command: `${'c'.repeat(24 * 1024)} CMD_END` }
    const oversizedUser = `${'u'.repeat(24 * 1024)} USER_END`
    const oversizedSystem = `${'s'.repeat(24 * 1024)} SYS_END`

    const textBlock = {
      type: 'text' as const,
      text: assistantReply,
      presentation: 'normal' as const
    }
    const items = replacementItems(
      [
        {
          id: 'm-user',
          role: 'user',
          timestamp: null,
          source: 'transcript',
          blocks: [{ type: 'text', text: oversizedUser }]
        },
        {
          id: 'm-system',
          role: 'system',
          timestamp: null,
          source: 'transcript',
          blocks: [{ type: 'text', text: oversizedSystem }]
        },
        {
          id: 'm-assistant',
          role: 'assistant',
          timestamp: null,
          source: 'transcript',
          blocks: [
            textBlock,
            { type: 'tool-call', name: 'Bash', callId: 'call-1', input: oversizedToolInput },
            { type: 'tool-result', callId: 'call-1', output: oversizedToolOutput }
          ]
        }
      ],
      [
        { provider: 'legacy', agent: 'claude', sessionId: 's1', recordId: 'r-user' },
        { provider: 'legacy', agent: 'claude', sessionId: 's1', recordId: 'r-system' },
        { provider: 'legacy', agent: 'claude', sessionId: 's1', recordId: 'r-assistant' }
      ],
      LEGACY_IMPORT_BLOCK_LIMITS
    )

    const [userItem, systemItem, assistantItem] = items
    expect(userItem?.body.kind).toBe('message')
    if (userItem?.body.kind === 'message' && userItem.body.blocks[0]?.type === 'text') {
      expect(userItem.body.blocks[0].text).toContain('[Orca: output truncated —')
      expect(userItem.body.blocks[0].text).not.toContain('USER_END')
    }

    expect(systemItem?.body.kind).toBe('message')
    if (systemItem?.body.kind === 'message' && systemItem.body.blocks[0]?.type === 'text') {
      expect(systemItem.body.blocks[0].text).toContain('[Orca: output truncated —')
      expect(systemItem.body.blocks[0].text).not.toContain('SYS_END')
    }

    expect(assistantItem?.body.kind).toBe('message')
    if (assistantItem?.body.kind === 'message') {
      const [first, second, third] = assistantItem.body.blocks
      // Preserves exact original text block including metadata and full 37,380-byte content.
      expect(first).toBe(textBlock)
      expect(first?.type === 'text' && first.text.endsWith(FINAL_CITATION)).toBe(true)

      // Mixed tool-call input and tool-result output in the same assistant message stay bounded at 16 KiB.
      expect(second?.type).toBe('tool-call')
      if (second?.type === 'tool-call') {
        expect(second.input).toMatchObject({ truncated: true })
      }
      expect(third?.type).toBe('tool-result')
      if (third?.type === 'tool-result') {
        expect(third.output).toContain('[Orca: output truncated —')
        expect(third.output).not.toContain('TOOL_END')
      }
    }
  })

  it('evicts older items in the recent-import window when whole assistant replies exceed the budget', () => {
    const replyA = buildMultilingualText(TARGET_REPLY_BYTES, ' [reply-A]')
    const replyB = buildMultilingualText(TARGET_REPLY_BYTES, ' [reply-B]')
    const items = replacementItems(
      [
        {
          id: 'a',
          role: 'assistant',
          timestamp: null,
          source: 'transcript',
          blocks: [{ type: 'text', text: replyA }]
        },
        {
          id: 'b',
          role: 'assistant',
          timestamp: null,
          source: 'transcript',
          blocks: [{ type: 'text', text: replyB }]
        }
      ],
      [
        { provider: 'legacy', agent: 'claude', sessionId: 's1', recordId: 'r-a' },
        { provider: 'legacy', agent: 'claude', sessionId: 's1', recordId: 'r-b' }
      ],
      LEGACY_IMPORT_BLOCK_LIMITS
    )

    // Budget fits one ~37 KiB reply but not two.
    const window = createNewestItemWindow(50_000)
    for (const item of items) {
      window.push(item)
    }
    const retained = window.items()
    expect(retained).toHaveLength(1)
    expect(retained[0]?.body).toEqual({
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: replyB }]
    })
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

  it('bounds OpenCode legacy import to MAX_LEGACY_IMPORT_RETAINED_BYTES while keeping newest assistant replies whole', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'orca-import-text-opencode-'))
    const dbPath = join(tempDir, 'opencode.db')
    const db = new Database(dbPath)
    try {
      db.exec(`
        CREATE TABLE session (id TEXT PRIMARY KEY);
        CREATE TABLE message (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          time_created INTEGER NOT NULL,
          time_updated INTEGER NOT NULL,
          data TEXT NOT NULL
        );
        CREATE TABLE part (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          time_updated INTEGER NOT NULL,
          data TEXT NOT NULL
        );
        INSERT INTO session (id) VALUES ('ses-1');
      `)
      const insertMessage = db.prepare(
        'INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)'
      )
      const insertPart = db.prepare(
        'INSERT INTO part (id, message_id, session_id, time_updated, data) VALUES (?, ?, ?, ?, ?)'
      )
      // 650 x 30 KiB (~19.5 MiB) spans two 500-message SQLite pages (each under the 16 MiB
      // per-page query budget) while exceeding MAX_LEGACY_IMPORT_RETAINED_BYTES (16 MiB).
      const chunk = 'x'.repeat(30 * 1024)
      for (let i = 0; i < 650; i++) {
        const msgId = `msg-${String(i).padStart(3, '0')}`
        insertMessage.run(msgId, 'ses-1', 1000 + i, 1000 + i, JSON.stringify({ role: 'assistant' }))
        insertPart.run(
          `part-${i}`,
          msgId,
          'ses-1',
          1000 + i,
          JSON.stringify({ type: 'text', text: `${chunk} [end-${i}]` })
        )
      }
    } finally {
      db.close()
    }

    const originalReadPage = openCodeTranscriptDefaultDeps.readPage
    openCodeTranscriptDefaultDeps.readPage = async (args) => readOpenCodeTranscriptPage(args)
    let prepared: Awaited<ReturnType<typeof prepareLegacyTranscriptImport>>
    try {
      prepared = await prepareLegacyTranscriptImport({
        agent: 'opencode',
        sessionId: 'ses-1',
        options: { filePath: dbPath }
      })
    } finally {
      openCodeTranscriptDefaultDeps.readPage = originalReadPage
    }
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) {
      return
    }
    const totalBytes = prepared.items.reduce(
      (sum, item) => sum + Buffer.byteLength(JSON.stringify(item), 'utf8'),
      0
    )
    expect(prepared.items.length).toBeLessThan(650)
    expect(prepared.items.length).toBeGreaterThan(0)
    expect(totalBytes).toBeLessThanOrEqual(MAX_LEGACY_IMPORT_RETAINED_BYTES)
    const newest = prepared.items.at(-1)
    expect(newest?.body.kind).toBe('message')
    if (newest?.body.kind === 'message' && newest.body.blocks[0]?.type === 'text') {
      expect(newest.body.blocks[0].text.endsWith('[end-649]')).toBe(true)
      expect(newest.body.blocks[0].text).not.toContain('[Orca: output truncated —')
    }
  })
})
