import { appendFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../journal-domain-schema'
import { JournalSqlBatch } from '../journal-sql-batch'
import { JournalSqlCommand } from '../journal-sql-command'
import type { JournalWriterCommand } from '../journal-writer-command'
import { journalContextEpoch } from '../context-epochs/journal-context-epoch'
import { claudeImportSnapshotDirectory } from './journal-claude-import-snapshot'
import { prepareClaudeImport, type PreparedClaudeImport } from './journal-claude-import-worker'
import { claudeImportTestEntries } from './journal-claude-import-worker-bundle.test-fixture'

const target = { sessionId: 'chat', epoch: 'epoch', ownerToken: 'writer' }
const providerHandle = {
  kind: 'claude' as const,
  sessionId: '036bbe91-0be6-4ad5-b63d-b247ec7298ae',
  leafUuid: null
}
let root: string
let path: string
let db: Database.Database
let workers: PreparedClaudeImport[]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-adopted-install-'))
  const project = join(root, '-workspace')
  await mkdir(project)
  path = join(project, `${providerHandle.sessionId}.jsonl`)
  await writeFile(path, transcript('proved snapshot'))
  workers = []
  db = new Database(join(root, 'journal.db'))
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO agent_session_records(session_id,record_json) VALUES('chat','{}')`).run()
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',1,1)`).run()
})

afterEach(async () => {
  await Promise.all(workers.map((worker) => worker.close()))
  db.close()
  await rm(root, { recursive: true, force: true })
})

function transcript(reply: string) {
  const row = (uuid: string, parentUuid: string | null, type: string, text: string) => ({
    uuid,
    parentUuid,
    type,
    sessionId: providerHandle.sessionId,
    cwd: '/workspace',
    timestamp: '2026-11-20T10:00:01.000Z',
    message: { role: type, content: [{ type: 'text', text }] }
  })
  const rows = [
    row('prompt', null, 'user', 'original prompt'),
    { ...row('side', null, 'user', 'unselected prompt'), isSidechain: true },
    row('stable', 'prompt', 'assistant', reply)
  ]
  return rows.map((entry) => JSON.stringify(entry)).join('\n') + '\n'
}

async function command(): Promise<JournalWriterCommand> {
  const prepared = await prepareClaudeImport(
    { directory: claudeImportSnapshotDirectory(root), path, sessionId: providerHandle.sessionId },
    undefined,
    claudeImportTestEntries()
  )
  workers.push(prepared)
  return {
    target,
    operation: {
      kind: 'epoch-replace',
      reason: 'legacy_import',
      providerHandle,
      fence: 1,
      adoptedHistory: {
        witness: await prepared.prove(),
        cursor: { epoch: journalContextEpoch(target.epoch, 0), sequence: 1 },
        cancelled: new Int32Array(new SharedArrayBuffer(4))
      },
      items: prepared.items
    },
    effects: [
      {
        kind: 'receipt',
        scope: { kind: 'caller', callerKey: 'client' },
        receipt: {
          operationId: 'operation',
          sessionId: target.sessionId,
          callerKey: 'client',
          method: 'agentSession.create',
          fingerprint: 'fixture',
          acceptedAt: 200,
          status: 'accepted',
          result: { kind: 'journal-row', epoch: 'epoch', sequence: 3 }
        }
      }
    ]
  }
}

function apply(command: JournalWriterCommand) {
  const executor = new JournalSqlCommand(db, root)
  return new JournalSqlBatch(db).run([command], (operation) => executor.apply(operation, 200))
}

function rows() {
  return db.prepare('SELECT item_id, payload_json FROM journal_items ORDER BY ordinal').all()
}

function receiptCount() {
  return db.prepare('SELECT COUNT(*) AS count FROM agent_session_command_receipts').get()?.count
}

it.each([
  'rewrite unselected during apply',
  'rewrite unselected and append during apply',
  'rewrite selected during apply',
  'append during apply',
  'cancel during apply',
  'SQL failure during apply'
] as const)(
  '%s settles history and receipt atomically',
  async (mutation) => {
    const input = await command()
    if (input.operation.kind !== 'epoch-replace') {
      throw new Error('fixture requires an import')
    }
    const cancelled = input.operation.adoptedHistory!.cancelled
    let mutated = false
    db.function('mutate_during_install', () => {
      if (mutated) {
        return null
      }
      mutated = true
      if (mutation === 'cancel during apply') {
        Atomics.store(cancelled, 0, 1)
        return null
      }
      if (mutation === 'rewrite selected during apply') {
        writeFileSync(path, transcript('edited snapshot'))
      } else if (mutation.startsWith('rewrite unselected')) {
        writeFileSync(
          path,
          transcript('proved snapshot').replace('unselected prompt', 'rewritten content')
        )
      }
      if (mutation.includes('append')) {
        appendFileSync(
          path,
          JSON.stringify({
            type: 'user',
            uuid: 'appended',
            parentUuid: 'stable',
            sessionId: providerHandle.sessionId,
            cwd: '/workspace',
            timestamp: '2026-11-20T10:00:02.000Z',
            message: { role: 'user', content: 'appended prompt' }
          }) + '\n'
        )
      }
      return null
    })
    db.exec(`CREATE TRIGGER during_adoption AFTER INSERT ON journal_items BEGIN
    ${mutation === 'SQL failure during apply' ? "SELECT RAISE(ABORT, 'install failed');" : 'SELECT mutate_during_install();'}
    END`)
    const applied = await apply(input)
    if (mutation !== 'cancel during apply' && mutation !== 'SQL failure during apply') {
      expect(applied.outcomes[0]).toMatchObject({ committed: true })
      expect(receiptCount()).toBe(1)
      expect(rows().map(({ item_id }) => item_id)).toEqual([
        `claude:${providerHandle.sessionId}:prompt`,
        `claude:${providerHandle.sessionId}:stable`
      ])
      expect(JSON.parse(String(rows()[1]?.payload_json)).body.blocks).toEqual([
        { type: 'text', text: 'proved snapshot' }
      ])
    } else {
      expect(applied.outcomes[0]).toMatchObject({
        committed: false,
        error: {
          message: expect.stringContaining(
            mutation === 'cancel during apply'
              ? 'The saved conversation import was cancelled.'
              : 'install failed'
          )
        }
      })
      expect(rows()).toEqual([])
      expect(receiptCount()).toBe(0)
    }
  }
)

it('keeps original bodies, ids and order when a founding retry targets a populated journal', async () => {
  const initial = await command()
  expect((await apply(initial)).outcomes[0]).toMatchObject({ committed: true })
  const before = rows()
  expect(before.map(({ item_id }) => item_id)).toEqual([
    `claude:${providerHandle.sessionId}:prompt`,
    `claude:${providerHandle.sessionId}:stable`
  ])
  await writeFile(path, transcript('reduced replacement'))
  const retry = await command()
  retry.effects = undefined
  const refused = await apply(retry)
  expect(refused.outcomes[0]).toMatchObject({
    committed: false,
    error: { code: 'ERR_ORCA_ADOPTED_DESTINATION_CHANGED' }
  })
  expect(rows()).toEqual(before)
  expect(receiptCount()).toBe(1)
})
