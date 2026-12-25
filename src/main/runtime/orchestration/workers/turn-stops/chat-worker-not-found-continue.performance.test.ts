import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openJournalDomainDatabase } from '../../../../native-chat/agent-session-journal/database/journal-domain-database'
import { JournalSqlScope } from '../../../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from '../../../../native-chat/agent-session-journal/status/journal-sql-status-context'
import { isJournalSqlLatestFailedTurn } from '../../../../native-chat/agent-session-journal/continuation/journal-sql-failed-turn-continuation'
import { readJournalDomainQueueStopState } from '../../../../native-chat/agent-session-journal/queued-messages/journal-domain-queue-pauses'
import { readJournalDomainUserStopInForce } from '../../../../native-chat/agent-session-journal/queued-messages/journal-domain-queue-reads'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import {
  createSupervisedHarness,
  disposeSupervisedHarnesses
} from './chat-worker-not-found-continue.test-fixture'

const tempDirs: string[] = []

afterEach(async () => {
  await disposeSupervisedHarnesses()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Antigravity 404 auto-continue zero hot-path performance contract', () => {
  it('adds zero journal tables, indexes, or triggers and zero hot-path overhead on ordinary sends and nonmatching errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-404-perf-'))
    tempDirs.push(dir)
    const { db } = openJournalDomainDatabase(join(dir, 'journal.sqlite'))
    try {
      const schemaObjects = db
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger')")
        .all()
        .map((row) => String(row.name))
      expect(schemaObjects).not.toContain('journal_waiting_cards')
      expect(schemaObjects).not.toContain('journal_submission_tags')
      expect(
        schemaObjects.filter(
          (name) => name.includes('waiting_cards') || name.includes('submission_tag')
        )
      ).toEqual([])
    } finally {
      db.close()
    }

    // Nonmatching worker errors incur zero host.send calls.
    const h = await createSupervisedHarness()
    const sendSpy = vi.spyOn(h.host, 'send')
    const nonMatching = await h.appendFailedTurn('turn-other', 'Connection timed out')
    await escalateChatWorkerError(nonMatching.failure, h.deps)
    expect(sendSpy).not.toHaveBeenCalled()
    expect(h.coordinatorMail().map((m) => m.type)).toEqual(['escalation'])

    // Ordinary send admission succeeds cleanly without touching any side tables.
    const ordinary = await h.rig.send('ordinary user message').result
    expect(ordinary.ok).toBe(true)
  })

  it('keeps latest-failed-turn and stop-state checks O(1) on older profiles without additive partial indexes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-404-fallback-'))
    tempDirs.push(dir)
    const { db } = openJournalDomainDatabase(join(dir, 'journal.sqlite'))
    try {
      // Simulate an existing pre-v1.4.286 profile without the newer additive partial indexes.
      db.exec('DROP INDEX IF EXISTS journal_items_usage_limit_status')
      db.exec('DROP INDEX IF EXISTS journal_items_root_turn_position')

      const sessionId = 'perf-session'
      const epoch = 'epoch-1'
      db.prepare(
        `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,last_activity_at,
          context_boundary,queue_resumed_sequence,queue_reopened_sequence)
         VALUES('ws-1',?,?,2000,1000,0,0,0)`
      ).run(sessionId, epoch)

      const insertItem = db.prepare(
        `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,
          owner_fence,hidden,root,kind,turn_id,turn_item_id,payload_json)
         VALUES(?,?,?,?,1,?,0,1,0,?,?,?,?,?)`
      )
      // Seed 500 earlier child turns before the latest failed root turn.
      for (let i = 1; i <= 500; i += 1) {
        insertItem.run(
          sessionId,
          epoch,
          `child-turn-${i}`,
          i,
          i,
          0,
          'turn',
          `ct-${i}`,
          null,
          JSON.stringify({
            itemId: `child-turn-${i}`,
            sequence: i,
            body: { kind: 'turn', turnId: `ct-${i}`, state: 'completed', outcome: 'success' }
          })
        )
      }
      // Seed the latest failed root turn plus 500 scoped tool rows under it.
      const failedTurnId = 'root-failed-turn'
      insertItem.run(
        sessionId,
        epoch,
        failedTurnId,
        600,
        600,
        1,
        'turn',
        't-failed',
        null,
        JSON.stringify({
          itemId: failedTurnId,
          sequence: 600,
          body: {
            kind: 'turn',
            turnId: 't-failed',
            state: 'completed',
            outcome: 'failure',
            completedAt: 1000
          }
        })
      )
      for (let i = 1; i <= 500; i += 1) {
        insertItem.run(
          sessionId,
          epoch,
          `tool-${i}`,
          600 + i,
          600 + i,
          1,
          'tool-call',
          null,
          failedTurnId,
          JSON.stringify({
            itemId: `tool-${i}`,
            sequence: 600 + i,
            body: { kind: 'tool-call', name: 'read', status: 'completed' }
          })
        )
      }

      const scope = new JournalSqlScope(db, sessionId, epoch)
      const ctx = new JournalSqlStatusContext(scope)
      const examinedBefore = scope.work.rows
      expect(isJournalSqlLatestFailedTurn(ctx, failedTurnId)).toBe(true)
      // Anchored strictly after failedTurnId: zero earlier child turns or scoped tool rows scanned.
      expect(scope.work.rows - examinedBefore).toBeLessThanOrEqual(4)

      const plan = db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT item_id FROM journal_items INDEXED BY journal_items_status_turn
           WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id IS NOT NULL
             AND (sequence,sequence_index,ordinal)>(?,?,?)
           ORDER BY sequence ASC, sequence_index ASC, ordinal ASC`
        )
        .all(sessionId, epoch, 600, 0, 600)
        .map((row) => String(row.detail))
        .join(' ')
      expect(plan).toContain('SEARCH journal_items USING INDEX journal_items_status_turn')
      expect(plan).not.toContain('TEMP B-TREE')

      const prepareSpy = vi.spyOn(db, 'prepare')
      const stopState = readJournalDomainQueueStopState(db, { sessionId, epoch })
      expect(stopState.marks.latestStop).toBeNull()
      expect(readJournalDomainUserStopInForce(db, { sessionId, epoch })).toBeNull()
      const queries = prepareSpy.mock.calls.map(([sql]) => String(sql))
      expect(queries.every((sql) => sql.includes('journal_chat_state'))).toBe(true)
      expect(queries.some((sql) => sql.includes('journal_items'))).toBe(false)

      // Stale continuation with 500 newer root turns stops on the first bounded batch (<= 8 rows).
      for (let i = 1; i <= 500; i += 1) {
        const seq = 1200 + i
        insertItem.run(
          sessionId,
          epoch,
          `newer-turn-${i}`,
          seq,
          seq,
          1,
          'turn',
          `nt-${i}`,
          null,
          JSON.stringify({
            itemId: `newer-turn-${i}`,
            sequence: seq,
            body: { kind: 'turn', turnId: `nt-${i}`, state: 'completed', outcome: 'success' }
          })
        )
      }
      const staleScope = new JournalSqlScope(db, sessionId, epoch)
      const staleCtx = new JournalSqlStatusContext(staleScope)
      const staleBefore = staleScope.work.rows
      expect(isJournalSqlLatestFailedTurn(staleCtx, failedTurnId)).toBe(false)
      expect(staleScope.work.rows - staleBefore).toBeLessThanOrEqual(4)
    } finally {
      db.close()
    }
  })
})
