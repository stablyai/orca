import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { runJournalTransaction } from './database/journal-database'
import { JournalSqlScope } from './journal-sql-scope'
import { readOperationWindowItems } from './journal-operation-window-rows'
import { editFilesFromToolPair } from '../../../shared/native-chat/tools/native-chat-edit-normalize'

const target = { sessionId: 'chat', epoch: 'epoch' }
const OUTPUT = 'line of tool output\n'.repeat(2_000)
const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function chatWithStoredOutput(): Database.Database {
  const db = new Database(':memory:')
  databases.push(db)
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',10,1)`).run()
  const item: AgentJournalRenderItem = {
    itemId: 'tool',
    revision: 1,
    sequence: 10,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: 'tool',
      input: {},
      state: 'completed',
      output: { head: OUTPUT, byteLength: OUTPUT.length, digest: 'd', truncated: false }
    }
  }
  runJournalTransaction(db, () =>
    writeJournalDomainCurrentItem(db, target, { item, hidden: false, ownerFence: 1 })
  )
  return db
}

const output = (items: AgentJournalRenderItem[]) => {
  const body = items.find((item) => item.itemId === 'tool')?.body
  return body?.kind === 'tool-call' ? body.output : undefined
}

it('restores no compressed output for a window read without tool output', () => {
  const db = chatWithStoredOutput()
  expect(
    db.prepare('SELECT octet_length(output_blob) IS NOT NULL AS stored FROM journal_items').get()!
      .stored
  ).toBe(1)
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  const without = output(readOperationWindowItems(scope, 0, { withoutToolOutput: true }))
  expect(without).toMatchObject({ head: '', truncated: true, byteLength: OUTPUT.length })
  expect(without && 'stored' in without).toBe(false)
  expect(scope.work.decodedBytes).toBeLessThan(OUTPUT.length / 10)
  expect(output(readOperationWindowItems(scope, 0, {}))?.head).toBe(OUTPUT)
})

const PATCH = `apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: MEMORY.md\n@@\n+- fact\n*** End Patch\nEOF`

function patchToolDb(head: string): Database.Database {
  const db = new Database(':memory:')
  databases.push(db)
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',10,1)`).run()
  const item: AgentJournalRenderItem = {
    itemId: 'tool',
    revision: 1,
    sequence: 10,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'exec_command',
      callId: 'tool',
      input: { cmd: PATCH },
      state: 'completed',
      output: { head, byteLength: Buffer.byteLength(head, 'utf8'), digest: 'd', truncated: false }
    }
  }
  runJournalTransaction(db, () =>
    writeJournalDomainCurrentItem(db, target, { item, hidden: false, ownerFence: 1 })
  )
  return db
}

// Without its output, only apply_patch's own success line still proves a command's patch landed,
// whether inline or stored in output_blob (>= 512 bytes) without inflating the blob.
it.each([
  [
    'an inline landed patch',
    'Wall time: 0 seconds\nOutput:\nSuccess. Updated the following files:\nM MEMORY.md\n',
    ['MEMORY.md'],
    false
  ],
  ['an inline failed patch', 'Exit code: 1\nOutput:\napply_patch verification failed\n', [], false],
  ['an inline quoted success line', 'log: Success. Updated the following files:\n', [], false],
  [
    'a stored landed patch',
    `Wall time: 0 seconds\nOutput:\nSuccess. Updated the following files:\n${'M notes.md\n'.repeat(80)}M MEMORY.md\n`,
    ['MEMORY.md'],
    true
  ],
  [
    'a stored failed patch',
    `Exit code: 1\nOutput:\n${'apply_patch verification failed\n'.repeat(40)}`,
    [],
    true
  ],
  [
    'a stored quoted success line',
    `${'log: Success. Updated the following files:\n'.repeat(30)}`,
    [],
    true
  ]
])('keeps the proof of %s through a read without tool output', (_, head, paths, stored) => {
  const db = patchToolDb(head)
  expect(
    db.prepare('SELECT octet_length(output_blob) IS NOT NULL AS stored FROM journal_items').get()!
      .stored
  ).toBe(stored ? 1 : 0)
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  const [read] = readOperationWindowItems(scope, 0, { withoutToolOutput: true })
  const body = read?.body
  const files =
    body?.kind === 'tool-call'
      ? editFilesFromToolPair({
          name: body.name,
          input: body.input,
          state: body.state,
          result: { output: body.output?.head }
        })
      : null
  expect((files ?? []).map((file) => file.path)).toEqual(paths)
  if (stored) {
    expect(scope.work.decodedBytes).toBeLessThan(head.length / 2)
    expect(output(readOperationWindowItems(scope, 0, {}))?.head).toBe(head)
  }
})
