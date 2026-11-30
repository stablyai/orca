import { writeFileSync } from 'node:fs'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../journal-domain-schema'
import { JournalSqlBatch } from '../journal-sql-batch'
import { JournalSqlCommand } from '../journal-sql-command'
import type { JournalWriterCommand } from '../journal-writer-command'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import { journalContextEpoch } from '../context-epochs/journal-context-epoch'

const target = { sessionId: 'chat', epoch: 'epoch', ownerToken: 'writer' }
const providerHandle = { kind: 'claude' as const, sessionId: 'provider-chat', leafUuid: null }
const bytes = 'first source record\n'
let root: string
let path: string
let db: Database.Database

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-adopted-install-'))
  path = join(root, 'source.jsonl')
  await writeFile(path, bytes)
  db = new Database(join(root, 'journal.db'))
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO agent_session_records(session_id,record_json) VALUES('chat','{}')`).run()
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',1,1)`).run()
})

afterEach(async () => {
  db.close()
  await rm(root, { recursive: true, force: true })
})

function item(mark: string): JournalReplacementItem {
  return {
    identity: { provider: 'claude', sessionId: providerHandle.sessionId, uuid: 'stable' },
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: mark }] },
    observedAt: 100,
    ownerFence: 0
  }
}

async function command(): Promise<JournalWriterCommand> {
  const { dev, ino, size, mtimeNs, ctimeNs } = await stat(path, { bigint: true })
  return {
    target,
    operation: {
      kind: 'epoch-replace',
      reason: 'legacy_import',
      providerHandle,
      fence: 1,
      adoptedHistory: {
        witness: { path, cutoff: size, dev, ino, mtimeNs, ctimeNs },
        cursor: { epoch: journalContextEpoch(target.epoch, 0), sequence: 1 },
        cancelled: new Int32Array(new SharedArrayBuffer(4))
      },
      items: [item('proved snapshot')]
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

it.each(['rewrite after witness', 'cancel during apply', 'SQL failure during apply'] as const)(
  '%s settles history and receipt atomically',
  async (mutation) => {
    const input = await command()
    if (input.operation.kind !== 'epoch-replace') {
      throw new Error('fixture requires an import')
    }
    const cancelled = input.operation.adoptedHistory!.cancelled
    db.function('change_source', () => {
      if (mutation === 'rewrite after witness') {
        writeFileSync(path, 'rewritten following the final witness\n')
      } else {
        Atomics.store(cancelled, 0, 1)
      }
      return null
    })
    db.exec(`CREATE TRIGGER during_adoption AFTER INSERT ON journal_items BEGIN
    ${mutation === 'SQL failure during apply' ? "SELECT RAISE(ABORT, 'install failed');" : 'SELECT change_source();'}
    END`)
    const applied = await apply(input)
    if (mutation === 'rewrite after witness') {
      expect(applied.outcomes[0]).toMatchObject({ committed: true })
      expect(receiptCount()).toBe(1)
      expect(JSON.parse(String(rows()[0]?.payload_json)).body.blocks).toEqual([
        { type: 'text', text: 'proved snapshot' }
      ])
    } else {
      expect(applied.outcomes[0]).toMatchObject({
        committed: false,
        error: {
          message:
            mutation === 'cancel during apply'
              ? 'The saved conversation import was cancelled.'
              : 'install failed'
        }
      })
      expect(rows()).toEqual([])
      expect(receiptCount()).toBe(0)
    }
  }
)

it('keeps original bodies, ids and order when a founding retry targets a populated journal', async () => {
  const initial = await command()
  const pending = await command()
  expect((await apply(initial)).outcomes[0]).toMatchObject({ committed: true })
  const before = rows()
  expect(before.map(({ item_id }) => item_id)).toEqual(['claude:provider-chat:stable'])
  const retry = await command()
  if (retry.operation.kind !== 'epoch-replace' || pending.operation.kind !== 'epoch-replace') {
    throw new Error('fixture requires an import')
  }
  await writeFile(path, 'different source contents\n')
  retry.operation.items = [item('reduced replacement')]
  retry.effects = undefined
  retry.operation.adoptedHistory = pending.operation.adoptedHistory
  const refused = await apply(retry)
  expect(refused.outcomes[0]).toMatchObject({
    committed: false,
    error: { code: 'ERR_ORCA_ADOPTED_DESTINATION_CHANGED' }
  })
  expect(rows()).toEqual(before)
  expect(receiptCount()).toBe(1)
})
