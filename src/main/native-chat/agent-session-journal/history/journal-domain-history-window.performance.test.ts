import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../../agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../dispatch/journal-domain-dispatch'
import { applyJournalDomainItem } from '../items/journal-domain-item'
import { readJournalDomainHistoryPage } from './journal-domain-history-page'
import { readJournalDomainOperationWindow } from '../operation-window/journal-domain-operation-window'
import { readJournalDomainOutline } from '../outline/journal-domain-outline'
import { readJournalDomainEarliestAcceptedOperationSequence } from '../chat-reads/journal-domain-send-and-prompt-reads'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import {
  OPENER_TURN_ROW_SQL,
  OUTLINE_SOURCE_ROW_SQL,
  QUEUE_CARD_CONSUMED_AS_SQL,
  SEND_QUEUED_CARD_SQL,
  SETTLED_SEND_STATE_SQL
} from '../database/journal-submission-window-indexes'
import { codexTurnLifecycleIdentity } from '../../../codex/structured/journal/codex-structured-journal-translation-turns'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  AGENT_SESSION_INITIAL_HISTORY_LIMIT
} from '../../../../shared/agent-session/agent-session-wire'
import { INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES } from '../../agent-session-wire/publication/history/agent-session-history-page-bounds'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  botGroupCompletedReply,
  botGroupTurnItems,
  botGroupTurnOperation,
  indexBotGroupJournal
} from '../../../../shared/bots/bot-group'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const target = { sessionId: 'chat', epoch: 'epoch' }
const facts = {
  identity: {
    sessionId: 'chat',
    workspaceId: 'workspace',
    hostId: 'host',
    agent: 'codex' as const,
    providerHandle: codexProviderHandle('thread')
  }
}

function buildToolHeavyJournal(
  turnCount: number,
  toolsPerTurn: number,
  toolPadBytes = 200
): Database {
  const directory = mkdtempSync(join(tmpdir(), 'orca-history-window-perf-'))
  directories.push(directory)
  const db = new Database(join(directory, 'journal.sqlite'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
     VALUES('chat','workspace','epoch',0,1)`
  ).run()
  const pad = 'x'.repeat(toolPadBytes)
  let now = 1_800_000_000_000
  db.exec('BEGIN IMMEDIATE')
  for (let t = 0; t < turnCount; t += 1) {
    const id = `op-${t}`
    const turn = codexTurnLifecycleIdentity('chat', `turn-${t}`)
    const turnItemId = agentJournalItemKey(turn)
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: `Turn ${t} prompt` }]
    }
    applyJournalDomainSubmission(
      db,
      directory,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: id,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat', body),
          fence: 1,
          origin: 'client',
          source: { kind: 'user' },
          handoverRecorded: true
        }
      },
      facts,
      now++
    )
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: {
          clientMessageId: id,
          fence: 1,
          state: 'accepted',
          providerIdentity: {
            provider: 'codex',
            threadId: 'thread',
            turnId: `turn-${t}`,
            ordinal: 0
          },
          answeredInTurn: { turn, via: 'start' }
        }
      },
      now++
    )
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: turn,
        body: {
          kind: 'turn',
          turnId: `turn-${t}`,
          state: 'completed',
          userItemId: `submission:${id}`,
          startedAt: now,
          completedAt: now + 10,
          outcome: 'success'
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
    for (let c = 0; c < toolsPerTurn; c += 1) {
      applyJournalDomainItem(
        db,
        target,
        {
          kind: 'item',
          identity: {
            provider: 'codex',
            threadId: 'thread',
            turnId: `turn-${t}`,
            ordinal: c + 1
          },
          body: {
            kind: 'tool-call',
            name: 'Bash',
            input: { cmd: `echo ${t}-${c}` },
            state: 'completed',
            output: { head: pad, byteLength: pad.length, digest: 'd', truncated: false }
          },
          options: { turnScope: { kind: 'turn', turnItemId }, fence: 1 }
        },
        now++
      )
    }
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: {
          provider: 'codex',
          threadId: 'thread',
          turnId: `turn-${t}`,
          ordinal: toolsPerTurn + 1
        },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: `Reply ${t}` }]
        },
        options: { turnScope: { kind: 'turn', turnItemId }, fence: 1 }
      },
      now++
    )
  }
  db.exec('COMMIT')
  return db
}

describe('bounded initial history window, outline index, and indexed earlier-operations lookup', () => {
  // PR #54968: one reply lookup in a fresh operation window must not build a submission index.
  it.each([100, 1000])('short-circuits a fresh reply lookup with %i kept submissions', (count) => {
    const db = buildToolHeavyJournal(count, 0)
    try {
      const alias = 'queued-latest'
      db.prepare(`UPDATE journal_submission_attempts
        SET dispatch_state='pending', payload_json=json_set(payload_json,'$.dispatchState','pending','$.queuedMessageId',?)
        WHERE session_id='chat' AND epoch='epoch' AND current=1 AND message_id='op-0'`).run(alias)
      db.prepare(`UPDATE journal_submission_attempts SET payload_json=json_set(payload_json,'$.queuedMessageId',?)
        WHERE session_id='chat' AND epoch='epoch' AND current=1 AND message_id=?`).run(
        alias,
        `op-${count - 1}`
      )

      const work: { iterations: number; comparisons: number }[] = []
      for (const distance of [2, 1]) {
        const turn = count - distance
        const turnId = `turn-${turn}`
        const { snapshot, complete } = readJournalDomainOperationWindow(
          new JournalSqlScope(db, 'chat', 'epoch'),
          { turnIds: [turnId], withoutToolOutput: true }
        )
        expect(complete).toBe(true)
        expect(snapshot.items).toHaveLength(3 * count)
        expect(snapshot.submissions).toHaveLength(count)
        expect(snapshot.submissions[0]?.dispatchState).toBe('pending')
        const turnKey = agentJournalItemKey(codexTurnLifecycleIdentity('chat', turnId))
        const operationId = distance === 1 ? alias : `op-${turn}`
        expect(botGroupTurnOperation(snapshot, turnKey)).toBe(operationId)

        let iterations = 0
        let comparisons = 0
        const submissions = Object.assign(snapshot.submissions.slice(), {
          *[Symbol.iterator]() {
            for (const submission of snapshot.submissions) {
              iterations++
              yield submission
            }
          },
          findLast(predicate: Parameters<typeof snapshot.submissions.findLast>[0]) {
            return snapshot.submissions.findLast((...args) => {
              comparisons++
              return predicate(...args)
            })
          }
        })
        const rows = botGroupTurnItems({ ...snapshot, submissions }, operationId)
        expect(botGroupCompletedReply(rows)?.full).toBe(`Reply ${turn}`)
        expect(rows).toEqual(indexBotGroupJournal(snapshot)(operationId))
        work.push({ iterations, comparisons })
      }
      expect(work).toEqual([
        { iterations: count, comparisons: 2 },
        { iterations: count, comparisons: 1 }
      ])
    } finally {
      db.close()
    }
  })

  it('uses journal_items_outline_source and skips tool-call rows at N and 10N', () => {
    const small = buildToolHeavyJournal(5, 20)
    const large = buildToolHeavyJournal(5, 200)
    try {
      const plan = small
        .prepare(
          `EXPLAIN QUERY PLAN SELECT outline_source_json FROM journal_items
           INDEXED BY journal_items_outline_source WHERE session_id=? AND epoch=? AND ${OUTLINE_SOURCE_ROW_SQL}
           ORDER BY sequence,sequence_index,ordinal`
        )
        .all('chat', 'epoch')
        .map((row) => String(row.detail))
      expect(plan.some((line) => line.includes('journal_items_outline_source'))).toBe(true)
      expect(plan.some((line) => line.includes('USE TEMP B-TREE'))).toBe(false)

      const countSources = (db: Database) =>
        Number(
          db
            .prepare(
              `SELECT COUNT(*) AS n FROM journal_items INDEXED BY journal_items_outline_source
               WHERE session_id=? AND epoch=? AND ${OUTLINE_SOURCE_ROW_SQL}`
            )
            .get('chat', 'epoch')?.n
        )
      // 5 turns × (user + turn + assistant) = 15 eligible rows regardless of 100 vs 1,000 tool calls.
      expect(countSources(small)).toBe(15)
      expect(countSources(large)).toBe(15)

      const smallOutline = readJournalDomainOutline(
        new JournalSqlScope(small, 'chat', 'epoch'),
        64 * 1024
      )
      const largeOutline = readJournalDomainOutline(
        new JournalSqlScope(large, 'chat', 'epoch'),
        64 * 1024
      )
      expect(smallOutline.outline.entries).toHaveLength(5)
      expect(largeOutline.outline.entries).toHaveLength(5)
    } finally {
      small.close()
      large.close()
    }
  })

  it('bounds tail and hydrate pages to 75 items and 1 MiB while preserving own-agent CLI reads', () => {
    const db = buildToolHeavyJournal(5, 30, 24 * 1024)
    try {
      const tail = readJournalDomainHistoryPage(db, {
        sessionId: 'chat',
        direction: 'tail',
        limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
      })
      expect(tail.ok).toBe(true)
      if (!tail.ok) {
        return
      }
      expect(tail.page.items.length).toBeLessThanOrEqual(AGENT_SESSION_INITIAL_HISTORY_LIMIT)
      expect(Buffer.byteLength(JSON.stringify(tail.page.items), 'utf8')).toBeLessThanOrEqual(
        INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES + 64 * 1024
      )
      expect(tail.page.hasOlder).toBe(true)

      const hydrate = readJournalDomainHistoryPage(db, {
        sessionId: 'chat',
        direction: 'hydrate'
      })
      expect(hydrate.ok).toBe(true)
      if (!hydrate.ok) {
        return
      }
      expect(hydrate.page.items.length).toBeLessThanOrEqual(AGENT_SESSION_INITIAL_HISTORY_LIMIT)
      expect(Buffer.byteLength(JSON.stringify(hydrate.page.items), 'utf8')).toBeLessThanOrEqual(
        INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES + 64 * 1024
      )

      // CLI reads (`scope: 'own-agent'`, `limit: 200`) keep the full 2 MiB budget so diffs do not hide assistant prose.
      const cli = readJournalDomainHistoryPage(db, {
        sessionId: 'chat',
        direction: 'tail',
        scope: 'own-agent',
        limit: AGENT_SESSION_HISTORY_MAX_LIMIT
      })
      expect(cli.ok).toBe(true)
      if (!cli.ok) {
        return
      }
      expect(cli.page.items.length).toBeGreaterThan(tail.page.items.length)
    } finally {
      db.close()
    }
  })

  it('bounds a sparse before page at its inclusive sequence and leaves older history pageable', () => {
    const db = buildToolHeavyJournal(4, 2)
    try {
      const page = readJournalDomainHistoryPage(db, {
        sessionId: 'chat',
        direction: 'before',
        cursor: { epoch: 'epoch', sequence: 24 },
        fromSequence: 13
      })
      expect(page.ok).toBe(true)
      if (!page.ok) {
        return
      }
      expect(page.page.items.map((item) => item.sequence)).toEqual([
        13, 15, 16, 17, 18, 19, 21, 22, 23
      ])
      expect(page.page.hasOlder).toBe(true)
      expect(page.page.window.nextCursor).toEqual({ epoch: 'epoch', sequence: 13 })

      const earlier = readJournalDomainHistoryPage(db, {
        sessionId: 'chat',
        direction: 'before',
        cursor: page.page.window.nextCursor
      })
      expect(earlier).toMatchObject({
        ok: true,
        page: { hasOlder: false, window: { oldest: { sequence: 1 }, newest: { sequence: 12 } } }
      })
    } finally {
      db.close()
    }
  })

  it('finds earlier accepted operations by index with constant examined rows at N and 10N', () => {
    const small = buildToolHeavyJournal(20, 2)
    const large = buildToolHeavyJournal(200, 2)
    try {
      const measure = (db: Database, opId: string, beforeSequence: number) => {
        const scope = new JournalSqlScope(db, 'chat', 'epoch')
        const earliest = readJournalDomainEarliestAcceptedOperationSequence(
          scope,
          [opId],
          beforeSequence
        )
        return { earliest, examined: scope.work.rows }
      }
      const atN = measure(small, 'op-0', 50)
      const at10N = measure(large, 'op-0', 500)
      expect(atN.earliest).toBe(1)
      expect(at10N.earliest).toBe(1)
      // Constant indexed lookups regardless of total history length.
      expect(at10N.examined).toBe(atN.examined)
      expect(at10N.examined).toBeLessThanOrEqual(10)

      // Brand-new or future sequence returns null.
      expect(measure(large, 'op-199', 50).earliest).toBeNull()
      expect(measure(large, 'op-nonexistent', 500).earliest).toBeNull()
      // Epoch mismatch returns null safely.
      const mismatched = readJournalDomainEarliestAcceptedOperationSequence(
        new JournalSqlScope(large, 'chat', 'epoch'),
        ['op-0'],
        500,
        'wrong-epoch'
      )
      expect(mismatched).toBeNull()
    } finally {
      small.close()
      large.close()
    }
  })

  it('keeps earlier-operations lookup constant across shared queued-card families at N=100 and N=1000', () => {
    const buildSharedCardFamily = (familySize: number): Database => {
      const db = buildToolHeavyJournal(familySize, 0)
      db.prepare(
        `UPDATE journal_submission_attempts
         SET payload_json = json_set(payload_json, '$.queuedMessageId', 'shared-card')
         WHERE session_id='chat' AND epoch='epoch' AND current=1`
      ).run()
      return db
    }
    const small = buildSharedCardFamily(100)
    const large = buildSharedCardFamily(1000)
    try {
      const measure = (db: Database, opId: string) => {
        const scope = new JournalSqlScope(db, 'chat', 'epoch')
        const earliest = readJournalDomainEarliestAcceptedOperationSequence(scope, [opId], 50)
        return { earliest, examined: scope.work.rows }
      }
      const directSmall = measure(small, 'op-0')
      const directLarge = measure(large, 'op-0')
      expect(directSmall.earliest).toBe(1)
      expect(directLarge.earliest).toBe(1)
      expect(directLarge.examined).toBe(directSmall.examined)
      expect(directLarge.examined).toBeLessThanOrEqual(4)

      const queuedSmall = measure(small, 'shared-card')
      const queuedLarge = measure(large, 'shared-card')
      expect(queuedSmall.earliest).toBe(1)
      expect(queuedLarge.earliest).toBe(1)
      expect(queuedLarge.examined).toBe(queuedSmall.examined)
      expect(queuedLarge.examined).toBeLessThanOrEqual(4)
    } finally {
      small.close()
      large.close()
    }
  })

  it('includes rejected ops and uses covering/partial indexes for unsettled queued cards and duplicate openers at N and 10N', () => {
    const buildAdverse = (n: number): Database => {
      const db = buildToolHeavyJournal(n, 0)
      // Mark op-0 as rejected at submitted_sequence=1 (with no turn/opener rows).
      db.prepare(
        `UPDATE journal_submission_attempts
         SET dispatch_state='rejected', submitted_sequence=1,
             payload_json=json_remove(json_set(payload_json, '$.dispatchState', 'rejected', '$.reason', 'Rate limit'), '$.providerItemId')
         WHERE session_id='chat' AND epoch='epoch' AND current=1 AND message_id='op-0'`
      ).run()
      db.prepare(
        `DELETE FROM journal_items WHERE session_id='chat' AND epoch='epoch' AND sequence<=3`
      ).run()
      // Create N unsettled (withdrawn) sends sharing queuedMessageId='unsettled-card'.
      db.prepare(
        `UPDATE journal_submission_attempts
         SET dispatch_state='withdrawn',
             payload_json=json_set(payload_json, '$.dispatchState', 'withdrawn', '$.queuedMessageId', 'unsettled-card')
         WHERE session_id='chat' AND epoch='epoch' AND current=1 AND message_id!='op-0' AND message_id!='op-1'`
      ).run()
      // Point all remaining root turn rows above sequence=200 at the same opener_item_id.
      db.prepare(
        `UPDATE journal_items SET opener_item_id='submission:op-1'
         WHERE session_id='chat' AND epoch='epoch' AND ${OPENER_TURN_ROW_SQL} AND sequence>20`
      ).run()
      return db
    }
    const small = buildAdverse(100)
    const large = buildAdverse(1000)
    try {
      const queuedPlan = large
        .prepare(
          `EXPLAIN QUERY PLAN SELECT message_id FROM journal_submission_attempts
           INDEXED BY journal_submission_queued_card_settled
           WHERE session_id=? AND epoch=? AND current=1 AND ${SETTLED_SEND_STATE_SQL}
           AND ${SEND_QUEUED_CARD_SQL}=? LIMIT 1`
        )
        .all('chat', 'epoch', 'unsettled-card')
        .map((row) => String(row.detail))
      expect(
        queuedPlan.some((line) => line.includes('journal_submission_queued_card_settled'))
      ).toBe(true)

      const openerPlan = large
        .prepare(
          `EXPLAIN QUERY PLAN SELECT sequence FROM journal_items
           INDEXED BY journal_items_opener_sequence
           WHERE session_id=? AND epoch=? AND opener_item_id=? AND ${OPENER_TURN_ROW_SQL}
           AND sequence>? AND sequence<? ORDER BY sequence ASC LIMIT 1`
        )
        .all('chat', 'epoch', 'submission:op-1', 0, 20)
        .map((row) => String(row.detail))
      expect(openerPlan.some((line) => line.includes('journal_items_opener_sequence'))).toBe(true)
      expect(openerPlan.some((line) => line.includes('USE TEMP B-TREE'))).toBe(false)

      // Rejected op at submitted_sequence=1 is recovered when tail starts at 26.
      expect(
        readJournalDomainEarliestAcceptedOperationSequence(
          new JournalSqlScope(large, 'chat', 'epoch'),
          ['op-0'],
          26
        )
      ).toBe(1)

      // Unsettled shared queued-card family: 0 examined rows at both N=100 and N=1000.
      const unsettledSmall = new JournalSqlScope(small, 'chat', 'epoch')
      const unsettledLarge = new JournalSqlScope(large, 'chat', 'epoch')
      expect(
        readJournalDomainEarliestAcceptedOperationSequence(unsettledSmall, ['unsettled-card'], 50)
      ).toBeNull()
      expect(
        readJournalDomainEarliestAcceptedOperationSequence(unsettledLarge, ['unsettled-card'], 50)
      ).toBeNull()
      expect(unsettledLarge.work.rows).toBe(unsettledSmall.work.rows)
      expect(unsettledLarge.work.rows).toBe(0)

      // Duplicate out-of-range opener rows: constant examined rows at N=100 and N=1000.
      const openerSmall = new JournalSqlScope(small, 'chat', 'epoch')
      const openerLarge = new JournalSqlScope(large, 'chat', 'epoch')
      readJournalDomainEarliestAcceptedOperationSequence(openerSmall, ['op-1'], 4)
      readJournalDomainEarliestAcceptedOperationSequence(openerLarge, ['op-1'], 4)
      expect(openerLarge.work.rows).toBe(openerSmall.work.rows)
    } finally {
      small.close()
      large.close()
    }
  })

  it('reads consumedAs via covering index with JSON bytes parsed independent of queued-card body size at N and 10N', () => {
    const measure = (
      count: number,
      bodyBytes: number
    ): { earliest: number | null; bytes: number; plan: string[] } => {
      const db = buildToolHeavyJournal(count, 0)
      try {
        const insertCard = db.prepare(
          `INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,state,position,command_turn_item_id,payload_json)
           VALUES('chat','epoch',?,1,'consumed',?,NULL,?)`
        )
        const cardIds: string[] = []
        // One transaction: per-row autocommit fsyncs took ~30s on Windows runners.
        db.exec('BEGIN IMMEDIATE')
        for (let i = 0; i < count; i += 1) {
          const cardId = `card-${i}`
          cardIds.push(cardId)
          insertCard.run(
            cardId,
            i + 1,
            JSON.stringify({
              body: { text: 'x'.repeat(bodyBytes), attachments: [] },
              consumedAs: `op-${i}`
            })
          )
        }
        db.exec('COMMIT')
        const plan = db
          .prepare(
            `EXPLAIN QUERY PLAN SELECT ${QUEUE_CARD_CONSUMED_AS_SQL} AS consumed_as
             FROM journal_queue_cards INDEXED BY journal_queue_consumed_as
             WHERE session_id=? AND epoch=? AND message_id IN (SELECT value FROM json_each(?))
             AND ${QUEUE_CARD_CONSUMED_AS_SQL} IS NOT NULL`
          )
          .all('chat', 'epoch', JSON.stringify(cardIds))
          .map((row) => String(row.detail))
        let bytes = 0
        const realParse = JSON.parse
        const spy = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
          bytes += String(text).length
          return realParse(text, reviver)
        })
        try {
          const earliest = readJournalDomainEarliestAcceptedOperationSequence(
            new JournalSqlScope(db, 'chat', 'epoch'),
            cardIds,
            count * 10
          )
          return { earliest, bytes, plan }
        } finally {
          spy.mockRestore()
        }
      } finally {
        db.close()
      }
    }

    for (const count of [10, 100]) {
      const tinyBody = measure(count, 64)
      const hugeBody = measure(count, 65_536)
      expect(tinyBody.earliest).toBe(1)
      expect(hugeBody.earliest).toBe(1)
      expect(
        hugeBody.plan.some((line) => line.includes('COVERING INDEX journal_queue_consumed_as'))
      ).toBe(true)
      expect(hugeBody.bytes).toBe(tinyBody.bytes)
      expect(hugeBody.bytes).toBeLessThan(count * 1024)
    }
  })
})
