import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../../agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../dispatch/journal-domain-dispatch'
import { applyJournalDomainItem } from '../items/journal-domain-item'
import { readJournalDomainOperationWindow } from '../operation-window/journal-domain-operation-window'
import { readJournalDomainHistoryPage } from './journal-domain-history-page'
import { AGENT_SESSION_INITIAL_HISTORY_LIMIT } from '#shared/agent-session/agent-session-wire'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { codexTurnLifecycleIdentity } from '../../../codex/structured/journal/codex-structured-journal-translation-turns'
import { codexProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  botGroupCompletedReply,
  botGroupTurnItems,
  botGroupTurnOperation,
  indexBotGroupJournal
} from '#shared/bots/groups/bot-group'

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
          { turnIds: [turnId], afterSequence: 0, withoutToolOutput: true }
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

  it('keeps initial client tail sizing and SQLite operation counts constant across 300, 3,000, and 30,000 rows', () => {
    const stats = [300, 3_000, 30_000].map((totalRows) => {
      const db = buildToolHeavyJournal(totalRows / 10, 7, 32)
      try {
        const io = { sqlCalls: 0, rowsScanned: 0 }
        const wrapped = new WeakSet<object>()
        const origPrepare = db.prepare.bind(db)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test spy wraps prepare with identical signature.
        db.prepare = ((sql: string) => {
          const stmt = origPrepare(sql)
          if (wrapped.has(stmt)) {
            return stmt
          }
          wrapped.add(stmt)
          const [all, get, iter] = [
            stmt.all.bind(stmt),
            stmt.get.bind(stmt),
            stmt.iterate.bind(stmt)
          ]
          stmt.all = (...a: Parameters<typeof all>) => {
            const out = all(...a)
            io.sqlCalls += 1
            io.rowsScanned += out.length
            return out
          }
          stmt.get = (...a: Parameters<typeof get>) => {
            const out = get(...a)
            io.sqlCalls += 1
            io.rowsScanned += Number(out !== undefined)
            return out
          }
          stmt.iterate = function* (...a: Parameters<typeof iter>) {
            io.sqlCalls += 1
            for (const row of iter(...a)) {
              io.rowsScanned += 1
              yield row
            }
          }
          return stmt
        }) as typeof db.prepare
        const res = readJournalDomainHistoryPage(db, {
          sessionId: 'chat',
          direction: 'tail',
          limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
        })
        expect(res.ok).toBe(true)
        const items = res.ok ? res.page.items : []
        const oldestTurnId =
          items[0]?.turnScope?.kind === 'turn' ? items[0].turnScope.turnItemId : undefined
        return {
          shape: {
            rows: totalRows,
            returned: items.length,
            turns: items.filter((i) => i.body.kind === 'turn').length,
            boundaryPresent:
              oldestTurnId === undefined || items.some((i) => i.itemId === oldestTurnId)
          },
          io
        }
      } finally {
        db.close()
      }
    })
    expect(stats.map((s) => s.shape)).toEqual([
      { rows: 300, returned: 99, turns: 10, boundaryPresent: true },
      { rows: 3_000, returned: 99, turns: 10, boundaryPresent: true },
      { rows: 30_000, returned: 99, turns: 10, boundaryPresent: true }
    ])
    expect([stats[1]!.io, stats[2]!.io]).toEqual([stats[0]!.io, stats[0]!.io])
  })
})
