import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  recordRolloutPayload,
  resetRolloutConfigForTests
} from '../../updater/rollout/rollout-flags'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { runJournalTransaction } from './database/journal-database'
import { applyJournalSqlMaintenance } from './journal-sql-maintenance'
import { setJournalStoredOutputWrites } from './journal-stored-output'
import { readJournalStoredItem } from './journal-stored-output-rows'
import { watchJournalStoredOutputRollout } from './journal-stored-output-rollout'

const target = { sessionId: 'chat', epoch: 'epoch' }
const OUTPUT = 'line of tool output\n'.repeat(2_000)
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  setJournalStoredOutputWrites(true)
  resetRolloutConfigForTests()
})

function tool(itemId: string, sequence: number): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: itemId,
      input: {},
      state: 'completed',
      output: { head: OUTPUT, byteLength: OUTPUT.length, digest: 'd', truncated: false }
    }
  }
}

it('stops compressed writes from the next row when an off block arrives mid-run', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'orca-stored-output-rollout-'))
  cleanups.push(() => rmSync(userData, { recursive: true, force: true }))
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '1.4.290',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const db = new Database(':memory:')
  cleanups.push(() => db.close())
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',20,1)`).run()
  const write = (item: AgentJournalRenderItem) =>
    runJournalTransaction(db, () =>
      writeJournalDomainCurrentItem(db, target, { item, hidden: false, ownerFence: 1 })
    )
  const stored = (itemId: string) =>
    db
      .prepare(
        'SELECT octet_length(output_blob) IS NOT NULL AS stored FROM journal_items WHERE item_id=?'
      )
      .get(itemId)!.stored
  // The writer's side of the owner's watch: the maintenance op the owner posts.
  const applied: boolean[] = []
  cleanups.push(
    watchJournalStoredOutputRollout(true, (enabled) => {
      applied.push(enabled)
      applyJournalSqlMaintenance(db, { kind: 'stored-output-writes', enabled })
    })
  )

  write(tool('before', 10))
  await recordRolloutPayload({
    rollout: { version: 1, flags: { 'journal-stored-output-writes': { state: 'off' } } }
  })
  write(tool('after', 11))

  expect(applied).toEqual([false])
  expect([stored('before'), stored('after')]).toEqual([1, 0])
  const row = db
    .prepare(`SELECT payload_json, output_blob FROM journal_items WHERE item_id='before'`)
    .get()!
  const kept = readJournalStoredItem(
    db,
    [target.sessionId, target.epoch],
    row.payload_json,
    row.output_blob
  )
  expect(kept.body.kind === 'tool-call' && kept.body.output?.head).toBe(OUTPUT)
})
