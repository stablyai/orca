import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { readJournalDomainContinuation } from '../continuation/journal-sql-continuation-context'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './journal-domain-schema-001'
import { migrateJournalDomainSchema } from './journal-domain-migrations'
import { runJournalTransaction } from './journal-database'
import { backfillJournalPromptEligibility } from './journal-prompt-eligibility'

it('resumes bounded legacy backfill across reopen and tracks writes before and after its cursor', () => {
  const directory = mkdtempSync(join(tmpdir(), 'journal-prompt-migration-'))
  const filename = join(directory, 'history.sqlite')
  let db = new Database(filename)
  const target = { sessionId: 'chat', epoch: 'epoch' }
  const insertPrompt = (sequence: number, hidden = 0) => {
    const itemId = `item-${sequence}`
    db.prepare(`INSERT INTO journal_items(
      session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,hidden,kind,message_role,prompt,payload_json
    ) VALUES('chat','epoch',?,?,1,?,0,1,?,'message','user',1,?)`).run(
      itemId,
      sequence,
      sequence,
      hidden,
      JSON.stringify({
        itemId,
        revision: 1,
        sequence,
        observedAt: sequence,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: itemId }] }
      })
    )
  }
  const indexedCount = () =>
    db.prepare('SELECT count(*) AS n FROM journal_delivered_prompts').get()?.n
  const page = () =>
    runJournalTransaction(db, () => backfillJournalPromptEligibility(db, target.sessionId))
  const handoff = () =>
    readJournalDomainContinuation(db, target, {
      kind: 'continuation-context',
      boundary: {
        beforeFence: 2,
        excludeSubmission: 'current',
        excludeStatus: true,
        maxScanRows: 0,
        maxReplyBytes: 2048
      }
    })
  try {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    db.pragma('user_version = 2')
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',601,1)`).run()
    runJournalTransaction(db, () => {
      for (let sequence = 1; sequence <= 600; sequence++) {
        insertPrompt(sequence)
      }
    })
    migrateJournalDomainSchema(db)
    expect(db.pragma('user_version', { simple: true })).toBe(2)
    expect(indexedCount()).toBe(0)
    expect(handoff()).toMatchObject({ context: { promptEligibilityPending: true } })
    expect(page().more).toBe(true)
    expect(indexedCount()).toBe(256)

    db.close()
    db = new Database(filename)
    // The previous writer's SQL still maintains membership, including inserts behind the cursor.
    runJournalTransaction(db, () => {
      db.exec("UPDATE journal_items SET hidden=1 WHERE item_id='item-2'")
      insertPrompt(0)
      insertPrompt(601)
      db.exec(`INSERT INTO journal_submission_attempts(
        session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,submitted_at,
        accepted_sequence,fingerprint,dispatch_state,payload_json
      ) VALUES('chat','epoch','send',601,0,1,'item-601',601,601,601,'send','rejected','{}')`)
    })
    expect(page().more).toBe(true)
    expect(indexedCount()).toBe(512)
    expect(page().more).toBe(false)
    expect(indexedCount()).toBe(600)
    expect(handoff()).toMatchObject({
      context: { items: [{ itemId: 'item-1' }, { itemId: 'item-600' }] }
    })

    db.exec(
      "UPDATE journal_submission_attempts SET dispatch_state='accepted' WHERE message_id='send'"
    )
    expect(handoff()).toMatchObject({
      context: { items: [{ itemId: 'item-1' }, { itemId: 'item-601' }] }
    })
    db.exec(`BEGIN;
      DELETE FROM journal_items WHERE item_id='item-601';
      ROLLBACK;`)
    expect(handoff()).toMatchObject({
      context: { items: [{ itemId: 'item-1' }, { itemId: 'item-601' }] }
    })
    db.exec("UPDATE journal_submission_attempts SET queued=1 WHERE message_id='send'")
    expect(handoff()).toMatchObject({
      context: { items: [{ itemId: 'item-1' }, { itemId: 'item-600' }] }
    })
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
