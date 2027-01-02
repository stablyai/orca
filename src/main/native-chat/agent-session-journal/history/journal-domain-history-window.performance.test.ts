import { describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { NodeSqliteStatement } from '../../../sqlite/node-sqlite-statement'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../../agent-session-attachments/agent-session-attachment-claims'
import { readJournalDomainOperationWindow } from '../operation-window/journal-domain-operation-window'
import { readJournalDomainHistoryPage } from './journal-domain-history-page'
import { AGENT_SESSION_INITIAL_HISTORY_LIMIT } from '#shared/agent-session/agent-session-wire'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { codexTurnLifecycleIdentity } from '../../../codex/structured/journal/codex-structured-journal-translation-turns'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import {
  botGroupCompletedReply,
  botGroupTurnItems,
  botGroupTurnOperation,
  indexBotGroupJournal
} from '#shared/bots/groups/bot-group'

const TURN_KEY_TEMPLATE = agentJournalItemKey(codexTurnLifecycleIdentity('chat', 'turn-__T__'))
const CODEX_ITEM_KEY_TEMPLATE = agentJournalItemKey({
  provider: 'codex',
  threadId: 'thread',
  turnId: 'turn-__T__',
  ordinal: 9999
})

function buildToolHeavyJournal(
  turnCount: number,
  toolsPerTurn: number,
  toolPadBytes = 200
): Database {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  const pad = 'x'.repeat(toolPadBytes)
  const stride = 3 + toolsPerTurn
  const timeStride = 4 + toolsPerTurn
  const baseNow = 1_800_000_000_000
  const wireVersion = AGENT_SESSION_ITEM_WIRE_VERSION

  db.exec('BEGIN IMMEDIATE')
  // Seed turns in SQLite inside one transaction so 30,000-row perf contracts stay fast on Windows.
  db.prepare(
    `WITH RECURSIVE turns(t) AS (
       SELECT 0 UNION ALL SELECT t + 1 FROM turns WHERE t + 1 < ?
     )
     INSERT INTO journal_items(
       session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
       hidden, root, subagent_row, turn_marker, wire_version, turn_item_id,
       kind, message_role, prompt, assistant_prose, turn_scope_kind, payload_json, placement_json
     )
     SELECT
       'chat', 'epoch', 'submission:op-' || t, t * ? + 1, 1, t * ? + 1, 0, 1,
       0, 1, 0, 0, ?, NULL,
       'message', 'user', 1, 0, 'thread',
       json_object(
         'itemId', 'submission:op-' || t,
         'revision', 1,
         'sequence', t * ? + 1,
         'observedAt', ? + t * ?,
         'body', json_object(
           'kind', 'message',
           'role', 'user',
           'blocks', json_array(json_object('type', 'text', 'text', 'Turn ' || t || ' prompt'))
         ),
         'turnScope', json_object('kind', 'thread')
       ),
       json_object(
         'itemId', 'submission:op-' || t,
         'observedAt', ? + t * ?,
         'turnScope', json_object('kind', 'thread')
       )
     FROM turns`
  ).run(turnCount, stride, stride, wireVersion, stride, baseNow, timeStride, baseNow, timeStride)

  db.prepare(
    `WITH RECURSIVE turns(t) AS (
       SELECT 0 UNION ALL SELECT t + 1 FROM turns WHERE t + 1 < ?
     )
     INSERT INTO journal_submission_attempts(
       session_id, epoch, message_id, attempt_sequence, attempt_index, current,
       item_id, ordinal, submitted_at, accepted_sequence, submitted_sequence,
       fingerprint, dispatch_state, dispatch_fence, admitted_personal, payload_json
     )
     SELECT
       'chat', 'epoch', 'op-' || t, t * ? + 1, 0, 1,
       'submission:op-' || t, t, ? + t * ?, t * ? + 1, t * ? + 1,
       'fp-' || t, 'accepted', 1, 1,
       json_object(
         'clientMessageId', 'op-' || t,
         'fence', 1,
         'payloadFingerprint', 'fp-' || t,
         'dispatchState', 'accepted',
         'providerItemId', replace(replace(?, '__T__', t), '9999', 0),
         'reason', NULL,
         'submittedAt', ? + t * ?,
         'resolvedAt', ? + t * ? + 1,
         'submittedSequence', t * ? + 1,
         'handoverRecorded', json('true'),
         'acceptedSequence', t * ? + 1,
         'origin', 'client',
         'source', json_object('kind', 'user'),
         'answeredInTurn', json_object('turnItemId', replace(?, '__T__', t), 'via', 'start')
       )
     FROM turns`
  ).run(
    turnCount,
    stride,
    baseNow,
    timeStride,
    stride,
    stride,
    CODEX_ITEM_KEY_TEMPLATE,
    baseNow,
    timeStride,
    baseNow,
    timeStride,
    stride,
    stride,
    TURN_KEY_TEMPLATE
  )

  db.prepare(
    `WITH RECURSIVE turns(t) AS (
       SELECT 0 UNION ALL SELECT t + 1 FROM turns WHERE t + 1 < ?
     )
     INSERT INTO journal_items(
       session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
       hidden, root, subagent_row, turn_marker, wire_version, turn_item_id,
       kind, turn_id, provider_turn_id, opener_item_id,
       lifecycle_state, turn_completed_at, turn_scope_kind, payload_json, placement_json
     )
     SELECT
       'chat', 'epoch', replace(?, '__T__', t), t * ? + 2, 1, t * ? + 2, 0, 1,
       0, 1, 0, 1, ?, NULL,
       'turn', 'turn-' || t, 'turn-' || t, 'submission:op-' || t,
       'completed', ? + t * ? + 12, 'thread',
       json_object(
         'itemId', replace(?, '__T__', t),
         'revision', 1,
         'sequence', t * ? + 2,
         'observedAt', ? + t * ? + 2,
         'body', json_object(
           'kind', 'turn',
           'turnId', 'turn-' || t,
           'state', 'completed',
           'userItemId', 'submission:op-' || t,
           'startedAt', ? + t * ? + 2,
           'completedAt', ? + t * ? + 12,
           'outcome', 'success'
         ),
         'turnScope', json_object('kind', 'thread')
       ),
       json_object(
         'itemId', replace(?, '__T__', t),
         'observedAt', ? + t * ? + 2,
         'turnScope', json_object('kind', 'thread')
       )
     FROM turns`
  ).run(
    turnCount,
    TURN_KEY_TEMPLATE,
    stride,
    stride,
    wireVersion,
    baseNow,
    timeStride,
    TURN_KEY_TEMPLATE,
    stride,
    baseNow,
    timeStride,
    baseNow,
    timeStride,
    baseNow,
    timeStride,
    TURN_KEY_TEMPLATE,
    baseNow,
    timeStride
  )

  if (toolsPerTurn > 0) {
    db.prepare(
      `WITH RECURSIVE
         turns(t) AS (SELECT 0 UNION ALL SELECT t + 1 FROM turns WHERE t + 1 < ?),
         tools(c) AS (SELECT 0 UNION ALL SELECT c + 1 FROM tools WHERE c + 1 < ?)
       INSERT INTO journal_items(
         session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
         hidden, root, subagent_row, turn_marker, wire_version, turn_item_id,
         kind, codex_thread_id, codex_turn_id, lifecycle_state, turn_scope_kind,
         payload_json, placement_json
       )
       SELECT
         'chat', 'epoch',
         replace(replace(?, '__T__', t), '9999', c + 1),
         t * ? + 3 + c, 1, t * ? + 3 + c, 0, 1,
         0, 1, 0, 0, ?, replace(?, '__T__', t),
         'tool-call', 'thread', 'turn-' || t, 'completed', 'turn',
         json_object(
           'itemId', replace(replace(?, '__T__', t), '9999', c + 1),
           'revision', 1,
           'sequence', t * ? + 3 + c,
           'observedAt', ? + t * ? + 3 + c,
           'body', json_object(
             'kind', 'tool-call',
             'name', 'Bash',
             'input', json_object('cmd', 'echo ' || t || '-' || c),
             'state', 'completed',
             'output', json_object(
               'head', ?,
               'byteLength', ?,
               'digest', 'd',
               'truncated', json('false')
             )
           ),
           'turnScope', json_object('kind', 'turn', 'turnItemId', replace(?, '__T__', t))
         ),
         json_object(
           'itemId', replace(replace(?, '__T__', t), '9999', c + 1),
           'observedAt', ? + t * ? + 3 + c,
           'turnScope', json_object('kind', 'turn', 'turnItemId', replace(?, '__T__', t))
         )
       FROM turns CROSS JOIN tools`
    ).run(
      turnCount,
      toolsPerTurn,
      CODEX_ITEM_KEY_TEMPLATE,
      stride,
      stride,
      wireVersion,
      TURN_KEY_TEMPLATE,
      CODEX_ITEM_KEY_TEMPLATE,
      stride,
      baseNow,
      timeStride,
      pad,
      pad.length,
      TURN_KEY_TEMPLATE,
      CODEX_ITEM_KEY_TEMPLATE,
      baseNow,
      timeStride,
      TURN_KEY_TEMPLATE
    )
  }

  db.prepare(
    `WITH RECURSIVE turns(t) AS (
       SELECT 0 UNION ALL SELECT t + 1 FROM turns WHERE t + 1 < ?
     )
     INSERT INTO journal_items(
       session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
       hidden, root, subagent_row, turn_marker, wire_version, turn_item_id,
       kind, message_role, codex_thread_id, codex_turn_id, assistant_prose, turn_scope_kind,
       payload_json, placement_json
     )
     SELECT
       'chat', 'epoch',
       replace(replace(?, '__T__', t), '9999', ?),
       t * ? + ?, 1, t * ? + ?, 0, 1,
       0, 1, 0, 0, ?, replace(?, '__T__', t),
       'message', 'assistant', 'thread', 'turn-' || t, 1, 'turn',
       json_object(
         'itemId', replace(replace(?, '__T__', t), '9999', ?),
         'revision', 1,
         'sequence', t * ? + ?,
         'observedAt', ? + t * ? + ?,
         'body', json_object(
           'kind', 'message',
           'role', 'assistant',
           'blocks', json_array(json_object('type', 'text', 'text', 'Reply ' || t))
         ),
         'turnScope', json_object('kind', 'turn', 'turnItemId', replace(?, '__T__', t))
       ),
       json_object(
         'itemId', replace(replace(?, '__T__', t), '9999', ?),
         'observedAt', ? + t * ? + ?,
         'turnScope', json_object('kind', 'turn', 'turnItemId', replace(?, '__T__', t))
       )
     FROM turns`
  ).run(
    turnCount,
    CODEX_ITEM_KEY_TEMPLATE,
    toolsPerTurn + 1,
    stride,
    stride,
    stride,
    stride,
    wireVersion,
    TURN_KEY_TEMPLATE,
    CODEX_ITEM_KEY_TEMPLATE,
    toolsPerTurn + 1,
    stride,
    stride,
    baseNow,
    timeStride,
    stride,
    TURN_KEY_TEMPLATE,
    CODEX_ITEM_KEY_TEMPLATE,
    toolsPerTurn + 1,
    baseNow,
    timeStride,
    stride,
    TURN_KEY_TEMPLATE
  )

  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
     VALUES('chat','workspace','epoch',?,1)`
  ).run(turnCount * stride)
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

  // Guards PR #98584: initial client tail read must keep SQLite operations, scanned rows, and page shape constant across 300, 3,000, and 30,000 rows.
  it('keeps initial client tail sizing and SQLite operation counts constant across 300, 3,000, and 30,000 rows', async () => {
    const io = countIo()
    try {
      for (const n of [300, 3_000]) {
        await expectIoAtScale(
          (totalRows) => {
            const db = buildToolHeavyJournal(totalRows / 10, 7, 32)
            io.spy('sql', db, 'prepare', 'exec')
            return db
          },
          (db) => {
            const origAll = NodeSqliteStatement.prototype.all
            const origGet = NodeSqliteStatement.prototype.get
            const origIter = NodeSqliteStatement.prototype.iterate
            let rowsScanned = 0
            const allSpy = vi
              .spyOn(NodeSqliteStatement.prototype, 'all')
              .mockImplementation(function (this: NodeSqliteStatement, ...args) {
                const out = origAll.apply(this, args)
                rowsScanned += out.length
                return out
              })
            const getSpy = vi
              .spyOn(NodeSqliteStatement.prototype, 'get')
              .mockImplementation(function (this: NodeSqliteStatement, ...args) {
                const out = origGet.apply(this, args)
                rowsScanned += Number(out !== undefined)
                return out
              })
            const iterSpy = vi
              .spyOn(NodeSqliteStatement.prototype, 'iterate')
              .mockImplementation(function* (this: NodeSqliteStatement, ...args) {
                for (const row of origIter.apply(this, args)) {
                  rowsScanned += 1
                  yield row
                }
              })
            try {
              const res = readJournalDomainHistoryPage(db, {
                sessionId: 'chat',
                direction: 'tail',
                limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
              })
              expect(res.ok).toBe(true)
              const items = res.ok ? res.page.items : []
              const s0 = items[0]?.turnScope
              const hasTurn = s0?.kind !== 'turn' || items.some((i) => i.itemId === s0.turnItemId)
              const turns = items.filter((i) => i.body.kind === 'turn').length
              expect([items.length, turns, hasTurn]).toEqual([99, 10, true])
              expect(rowsScanned).toBe(213)
            } finally {
              allSpy.mockRestore()
              getSpy.mockRestore()
              iterSpy.mockRestore()
            }
          },
          {
            n,
            ceiling: { fs: 0, rpc: 0, sql: 21 },
            io,
            cleanup: (db) => db.close()
          }
        )
      }
    } finally {
      io.restore()
    }
  })
})
