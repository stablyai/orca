import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { applyJournalDomainDispatch } from './journal-domain-dispatch'
import { applyJournalDomainItem } from './journal-domain-item'
import { readJournalDomainHistoryPage } from './journal-domain-history-page'
import { readJournalDomainOutline } from './journal-domain-outline'
import { readJournalDomainEarliestAcceptedOperationSequence } from './journal-domain-send-and-prompt-reads'
import { JournalSqlScope } from './journal-sql-scope'
import { OUTLINE_SOURCE_ROW_SQL } from './database/journal-submission-window-indexes'
import { codexTurnLifecycleIdentity } from '../../codex/structured/journal/codex-structured-journal-translation-turns'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  AGENT_SESSION_INITIAL_HISTORY_LIMIT
} from '../../../shared/agent-session/agent-session-wire'
import { INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES } from '../agent-session-wire/publication/history/agent-session-history-page-bounds'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'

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
})
