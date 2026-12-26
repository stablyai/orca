import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/database/journal-domain-migrations'
import { runJournalTransaction } from '../../native-chat/agent-session-journal/database/journal-database'
import { writeJournalDomainCurrentItem } from '../../native-chat/agent-session-journal/journal-domain-current-item'
import { readJournalDomainHistoryPage } from '../../native-chat/agent-session-journal/journal-domain-history-page'
import { readJournalDomainItemDetail } from '../../native-chat/agent-session-journal/journal-domain-item-presentation'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ChatExportRequest } from '../../../shared/agent-conversations/chat-export-contract'
import { writeChatExport } from '../../../cli/agents/chat-export-file'
import { readChatExportPage } from './chat-export-page'

it('exports every retained message in order and refuses a changed snapshot without publishing a file', async () => {
  const db = new Database(':memory:')
  const directory = await mkdtemp(join(tmpdir(), 'orca-chat-export-'))
  const target = { sessionId: 'export-chat', epoch: 'epoch-1' }
  const metadata = {
    orcaSessionId: 'export-chat',
    sessionId: 'export-chat',
    title: 'Notes <literal> ```',
    agent: 'codex',
    bot: 'Archive bot',
    createdAt: 1_000
  }
  let sequence = 0
  function append(body: AgentJournalItemBody, agentId?: string) {
    sequence++
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, target, {
        item: {
          itemId: `item-${sequence}`,
          revision: 1,
          sequence,
          observedAt: 1_000 + sequence,
          turnScope: { kind: 'thread' },
          ...(agentId ? { agentId } : {}),
          body
        },
        ordinal: sequence,
        hidden: false,
        ownerFence: 1
      })
      db.prepare('UPDATE journal_chat_state SET last_sequence=? WHERE session_id=?').run(
        sequence,
        target.sessionId
      )
    })
  }
  const source: Parameters<typeof readChatExportPage>[0] = {
    history: async (request, scope) => readJournalDomainHistoryPage(db, { ...request, scope }),
    historyItem: async (_session, itemId) => readJournalDomainItemDetail(db, target, itemId)
  }
  const readPage = async (request: ChatExportRequest) => ({
    metadata,
    ...(await readChatExportPage(source, target.sessionId, request))
  })
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      'INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence) VALUES(?,?,?,0,1)'
    ).run(target.sessionId, 'workspace-1', target.epoch)
    const literal = '```markdown\n# A heading\n<div>literal HTML</div>\n```'
    const longText = `${'ordinary message text\n'.repeat(110_000)}END-OF-LONG-MESSAGE`
    for (let index = 0; index < 230; index++) {
      append({
        kind: 'message',
        role: index % 2 === 0 ? 'user' : 'assistant',
        blocks: [
          {
            type: 'text',
            text: `message-${index}: ${index === 0 ? literal : index === 125 ? longText : 'saved'}`
          }
        ]
      })
    }
    append({
      kind: 'tool-call',
      name: 'read_file',
      input: { path: 'DO-NOT-EXPORT-INPUT' },
      state: 'completed',
      output: {
        head: 'DO-NOT-EXPORT-OUTPUT'.repeat(1_000),
        byteLength: 20_000,
        digest: 'fixture',
        truncated: false
      }
    })
    append({
      kind: 'message',
      role: 'reasoning',
      blocks: [{ type: 'text', text: 'DO-NOT-EXPORT-REASONING' }]
    })
    append({
      kind: 'message',
      role: 'system',
      blocks: [{ type: 'text', text: 'DO-NOT-EXPORT-SYSTEM' }]
    })
    append(
      {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'DO-NOT-EXPORT-CHILD' }]
      },
      'child'
    )
    append({
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'image-ref', path: '/fixture/never-read.png' }]
    })
    const posixAttachment =
      '/fixture/agent-session-attachments/12345678-1234-1234-1234-123456789abc/notes.txt'
    const windowsAttachment = String.raw`C:\Users\owner\Orca\agent-session-attachments\12345678-1234-1234-1234-123456789abc\draft notes.txt`
    const uncAttachment = String.raw`\\server\share\agent-session-attachments\12345678-1234-1234-1234-123456789abc\report.txt`
    const literalReferences =
      'Keep @/project/file.ts and `@/fixture/agent-session-attachments/12345678-1234-1234-1234-123456789abc/example.txt`.\n```text\n@/project/example.ts\n```'
    append({
      kind: 'message',
      role: 'user',
      blocks: [
        {
          type: 'text',
          text: `Before @${posixAttachment}\nBetween @"${windowsAttachment}"\nAfter @'${uncAttachment}'\n${literalReferences}`
        }
      ]
    })
    const destination = join(directory, 'chat.md')
    const result = await writeChatExport(readPage, target.sessionId, destination)
    expect(result.entries).toBe(233)
    const markdown = await readFile(destination, 'utf8')
    let previous = -1
    for (let index = 0; index < 230; index++) {
      const position = markdown.indexOf(`message-${index}: `)
      expect(position).toBeGreaterThan(previous)
      previous = position
    }
    expect(markdown).toContain(literal)
    expect(markdown).toContain(longText)
    expect(markdown).toContain('read_file')
    expect(markdown).toContain('[Image attachment; bytes not exported]')
    expect(markdown).not.toContain('DO-NOT-EXPORT-')
    expect(markdown).not.toContain('/fixture/never-read.png')
    expect(
      markdown.includes(
        `Before [File attachment; bytes not exported]\nBetween [File attachment; bytes not exported]\nAfter [File attachment; bytes not exported]\n${literalReferences}`
      )
    ).toBe(true)
    for (const attachment of [posixAttachment, windowsAttachment, uncAttachment]) {
      expect(markdown.includes(attachment)).toBe(false)
    }
    if (process.platform !== 'win32') {
      expect((await stat(destination)).mode & 0o777).toBe(0o600)
    }

    const initial = await readPage({ id: target.sessionId })
    expect(initial.nextCursor).not.toBeNull()
    append({ kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'New message' }] })
    expect(
      await readPage({
        id: target.sessionId,
        snapshot: initial.snapshot,
        before: initial.nextCursor!
      }).then(
        () => 'accepted',
        () => 'rejected'
      )
    ).toBe('rejected')

    const failed = join(directory, 'changed.md')
    let changed = false
    await expect(
      writeChatExport(
        async (request) => {
          if (request.before && !changed) {
            changed = true
            append({
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'Changed during export' }]
            })
          }
          return readPage(request)
        },
        target.sessionId,
        failed
      )
    ).rejects.toMatchObject({ code: 'chat_export_changed' })
    expect(await readdir(directory)).toEqual(['chat.md'])
    await writeFile(destination, 'existing archive')
    await expect(writeChatExport(readPage, target.sessionId, destination)).rejects.toMatchObject({
      code: 'EEXIST'
    })
    expect(await readFile(destination, 'utf8')).toBe('existing archive')
    expect(await readdir(directory)).toEqual(['chat.md'])
    append({
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'retained text '.repeat(400_000) }]
    })
    await expect(writeChatExport(readPage, target.sessionId, failed)).rejects.toMatchObject({
      code: 'chat_export_incomplete'
    })
    expect(await readdir(directory)).toEqual(['chat.md'])
  } finally {
    db.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it('bounds hydrated pages without splitting or losing same-sequence items', async () => {
  const db = new Database(':memory:')
  const target = { sessionId: 'grouped-export', epoch: 'epoch-1' }
  const source: Parameters<typeof readChatExportPage>[0] = {
    history: async (request, scope) => readJournalDomainHistoryPage(db, { ...request, scope }),
    historyItem: async (_session, itemId) => readJournalDomainItemDetail(db, target, itemId)
  }
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      'INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence) VALUES(?,?,?,4,1)'
    ).run(target.sessionId, 'workspace-1', target.epoch)
    runJournalTransaction(db, () => {
      for (let sequence = 1; sequence <= 4; sequence++) {
        for (let sequenceIndex = 0; sequenceIndex < 2; sequenceIndex++) {
          writeJournalDomainCurrentItem(db, target, {
            item: {
              itemId: `${sequence}-${sequenceIndex}`,
              revision: 1,
              sequence,
              sequenceIndex,
              observedAt: 1_000,
              turnScope: { kind: 'thread' },
              body: {
                kind: 'message',
                role: 'assistant',
                blocks: [{ type: 'text', text: 'ordinary saved text '.repeat(30) }]
              }
            },
            ordinal: sequence * 2 + sequenceIndex,
            hidden: false,
            ownerFence: 1
          })
        }
      }
    })
    const budget = 1_800
    let page = await readChatExportPage(source, target.sessionId, {}, budget)
    const snapshot = page.snapshot
    expect(page.entries.map((entry) => entry.itemId)).toEqual(['4-0', '4-1'])
    expect(page.nextCursor).toEqual({ epoch: target.epoch, sequence: 4 })
    let ids: string[] = []
    for (;;) {
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(budget)
      expect(page.entries).toHaveLength(2)
      ids = [...page.entries.map((entry) => entry.itemId), ...ids]
      if (!page.nextCursor) {
        break
      }
      page = await readChatExportPage(
        source,
        target.sessionId,
        { snapshot, before: page.nextCursor },
        budget
      )
    }
    expect(ids).toEqual(['1-0', '1-1', '2-0', '2-1', '3-0', '3-1', '4-0', '4-1'])
    await expect(readChatExportPage(source, target.sessionId, {}, 500)).rejects.toMatchObject({
      code: 'chat_export_incomplete'
    })
  } finally {
    db.close()
  }
})
