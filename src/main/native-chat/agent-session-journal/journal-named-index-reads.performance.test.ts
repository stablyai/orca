// #83551: Orca reads the background tasks of each open Claude chat at a restart, and the automation
// results when it hands over a person's message. The journal keeps no table statistics, so without a
// named index SQLite opened nearly every row of a long chat to find a few.
import type Database from '../../sqlite/sync-database'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  PREVIEW_PREFIX,
  PREVIEW_TARGET,
  previewJournalDatabase,
  previewJournalReads
} from './items/journal-preview-rows.test-support'
import { readJournalDomainBotMemorySources } from './chat-reads/journal-domain-bot-memory-sources'
import { JournalSqlScope } from './chat-reads/journal-sql-scope'
import { applyJournalDomainContextCommand } from './context-epochs/journal-domain-context-command'
import { journalDomainContextHead } from './continuation/journal-sql-continuation-context'
import { runJournalTransaction } from './database/journal-database'
import {
  JOURNAL_ASYNC_QUESTION_INDEXES,
  JOURNAL_ASYNC_QUESTION_ROWS
} from './database/journal-async-question-index'
import { writeJournalDomainCurrentItem } from './items/journal-domain-current-item'
import { readJournalDomainClaudeIdentities } from './provider-history/journal-sql-claude-identities'
import { readJournalSqlOpenAsyncQuestion } from './status/journal-sql-status-async-questions'
import { JournalSqlStatusContext } from './status/journal-sql-status-context'
import {
  readJournalSqlRequestStatus,
  readJournalSqlTurnFailure
} from './status/journal-sql-status-requests'

let db: Database.Database

beforeEach(() => {
  db = previewJournalDatabase()
})
afterEach(() => db.close())

/** SQLite's plan for the one query containing `part` that `read` really prepares. */
async function planOf(
  part: string,
  read: () => unknown,
  ...params: (string | number)[]
): Promise<string> {
  const prepare = vi.spyOn(db, 'prepare')
  await read()
  const queries = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes(part))
  prepare.mockRestore()
  expect(queries).toHaveLength(1)
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${queries[0]}`).all(...PREVIEW_PREFIX, ...params)
  return plan.map((row) => String(row.detail)).join('\n')
}

it('finds background tasks by item key instead of opening every message', async () => {
  const read = () => readJournalDomainClaudeIdentities(db, PREVIEW_PREFIX)
  expect(await planOf("'background-task'", read, 'a', 'b')).toContain(
    '(session_id=? AND epoch=? AND item_id>? AND item_id<?)'
  )
})

it('finds automation results by kind instead of walking the chat', async () => {
  const { automationResultNotes } = previewJournalReads(db)
  expect(await planOf("kind='status'", automationResultNotes, 0)).toContain(
    'journal_items_kind (session_id=? AND epoch=? AND kind=?)'
  )
})

it('bounds status unknown-prompt scans to the turn gap and keeps descending order and ties', async () => {
  runJournalTransaction(db, () => {
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 'old-unknown',
        sequence: 1,
        revision: 1,
        observedAt: 1,
        turnScope: { kind: 'unknown' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'old' }] }
      },
      ordinal: 1,
      hidden: false,
      ownerFence: 1
    })
    for (let i = 1; i <= 10; i++) {
      writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
        item: {
          itemId: `u-${i}`,
          sequence: i * 2,
          revision: 1,
          observedAt: i * 2,
          turnScope: { kind: 'thread' },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `p${i}` }] }
        },
        ordinal: i * 2,
        hidden: false,
        ownerFence: 1
      })
      writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
        item: {
          itemId: `t-${i}`,
          sequence: i * 2 + 1,
          revision: 1,
          observedAt: i * 2 + 1,
          turnScope: { kind: 'thread' },
          body: {
            kind: 'turn',
            turnId: `t-${i}`,
            userItemId: `u-${i}`,
            state: 'completed',
            outcome: 'success',
            completedAt: i * 2 + 1
          }
        },
        ordinal: i * 2 + 1,
        hidden: false,
        ownerFence: 1
      })
    }
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 'steered-tail',
        sequence: 22,
        revision: 1,
        observedAt: 22,
        turnScope: { kind: 'turn', turnItemId: 't-10' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'steer' }] }
      },
      ordinal: 22,
      hidden: false,
      ownerFence: 1
    })
  })

  const statusRead = () => {
    const scope = new JournalSqlScope(db, PREVIEW_TARGET.sessionId, PREVIEW_TARGET.epoch)
    const status = readJournalSqlRequestStatus(new JournalSqlStatusContext(scope), 1)
    return { status, rows: scope.work.rows }
  }
  const plan = await planOf("turn_scope_kind='unknown'", statusRead, 21, 0, 21, 1)
  expect(plan).toContain(
    'journal_items_status_prompt (session_id=? AND epoch=? AND (sequence,sequence_index,ordinal)>(?,?,?))'
  )
  const settled = statusRead()
  expect(settled.status.latestRequest?.id).toBe('t-10')
  // Never reaches old-unknown before t-10.
  expect(settled.rows).toBeLessThanOrEqual(10)

  // unknown < failed send < unknown in one gap above t-10: newest unknown wins over failed send.
  const failedItemId = agentJournalSubmissionKey('m-fail')
  runJournalTransaction(db, () => {
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 'gap-u1',
        sequence: 23,
        revision: 1,
        observedAt: 23,
        turnScope: { kind: 'unknown' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'u1' }] }
      },
      ordinal: 23,
      hidden: false,
      ownerFence: 1
    })
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: failedItemId,
        sequence: 24,
        revision: 1,
        observedAt: 24,
        turnScope: { kind: 'thread' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'fail' }] }
      },
      ordinal: 24,
      hidden: false,
      ownerFence: 1
    })
    db.prepare(`INSERT INTO journal_submission_attempts(
      session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,
      submitted_at,accepted_sequence,request_failure,fingerprint,dispatch_state,payload_json
    ) VALUES(?,?,'m-fail',24,0,1,?,24,24,24,1,'fp','rejected',?)`).run(
      ...PREVIEW_PREFIX,
      failedItemId,
      JSON.stringify({
        clientMessageId: 'm-fail',
        dispatchState: 'rejected',
        submittedAt: 24,
        acceptedSequence: 24,
        resolvedAt: 24,
        rejection: { kind: 'writeFailed' }
      })
    )
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 'gap-u2',
        sequence: 25,
        revision: 1,
        observedAt: 25,
        turnScope: { kind: 'unknown' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'u2' }] }
      },
      ordinal: 25,
      hidden: false,
      ownerFence: 1
    })
  })
  expect(statusRead().status.latestRequest).toBeNull()

  // Mirror: remove gap-u2 so failed send is newest above gap-u1.
  db.prepare('DELETE FROM journal_items WHERE item_id=?').run('gap-u2')
  expect(statusRead().status.latestRequest?.kind).toBe('refused-send')

  // Same-position tie: command turn and unknown prompt share (sequence, sequence_index, ordinal).
  runJournalTransaction(db, () => {
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 'cmd-u',
        sequence: 29,
        revision: 1,
        observedAt: 29,
        turnScope: { kind: 'thread' },
        body: {
          kind: 'message',
          role: 'user',
          command: { name: 'compact' },
          blocks: [{ type: 'text', text: '/compact' }]
        }
      },
      ordinal: 29,
      hidden: false,
      ownerFence: 1
    })
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 'cmd-t',
        sequence: 30,
        sequenceIndex: 0,
        revision: 1,
        observedAt: 30,
        turnScope: { kind: 'thread' },
        body: {
          kind: 'turn',
          turnId: 'cmd-t',
          userItemId: 'cmd-u',
          state: 'completed',
          outcome: 'success',
          completedAt: 30
        }
      },
      ordinal: 30,
      hidden: false,
      ownerFence: 1
    })
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 'same-pos-u',
        sequence: 30,
        sequenceIndex: 0,
        revision: 1,
        observedAt: 30,
        turnScope: { kind: 'unknown' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'tie' }] }
      },
      ordinal: 30,
      hidden: false,
      ownerFence: 1
    })
  })
  expect(statusRead().status.latestRequest).toBeNull()
})

it('uses journal_items_user_message without a point and matches public context epoch after replacement', async () => {
  runJournalTransaction(db, () => {
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 'u-bob',
        sequence: 20,
        revision: 1,
        observedAt: 20,
        turnScope: { kind: 'thread' },
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'second' }],
          memorySource: 'Slack, Bob'
        }
      },
      ordinal: 1,
      hidden: false,
      ownerFence: 1
    })
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 'u-alice',
        sequence: 5,
        revision: 1,
        observedAt: 5,
        turnScope: { kind: 'thread' },
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'first' }],
          memorySource: 'Slack, Alice'
        }
      },
      ordinal: 2,
      hidden: false,
      ownerFence: 1
    })
  })

  const noPoint = () =>
    readJournalDomainBotMemorySources(
      new JournalSqlScope(db, PREVIEW_TARGET.sessionId, PREVIEW_TARGET.epoch),
      null
    )
  // Single pass over journal_items: each user row is opened once (no second rowid lookup).
  const noPointPlan = await planOf('journal_items', noPoint)
  expect(noPointPlan.split('\n')).toEqual([
    expect.stringContaining('journal_items_user_message (session_id=? AND epoch=?)')
  ])
  expect(noPoint().places.map((p) => p.place)).toEqual(['Slack, Alice', 'Slack, Bob'])
  expect(noPoint()).toEqual(
    readJournalDomainBotMemorySources(
      new JournalSqlScope(db, PREVIEW_TARGET.sessionId, PREVIEW_TARGET.epoch),
      -1
    )
  )

  const beforeReplace = journalDomainContextHead(db, PREVIEW_TARGET)
  runJournalTransaction(db, () => {
    applyJournalDomainContextCommand(
      db,
      PREVIEW_TARGET,
      {
        kind: 'epoch-replace',
        reason: 'legacy_import',
        providerHandle: { kind: 'codex', threadId: 't-1' },
        fence: 1,
        items: [
          {
            identity: { provider: 'orca', clientMessageId: 'rep-1' },
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'r1' }],
              memorySource: 'Slack, Alice'
            },
            observedAt: 100,
            ownerFence: 1
          }
        ]
      },
      100
    )
  })
  const afterReplace = journalDomainContextHead(db, PREVIEW_TARGET)
  runJournalTransaction(db, () => {
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 'rep-2',
        sequence: afterReplace.sequence + 1,
        revision: 1,
        observedAt: 101,
        turnScope: { kind: 'thread' },
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'r2' }],
          memorySource: 'Slack, Carol'
        }
      },
      hidden: false,
      ownerFence: 1
    })
  })

  // Saved point after replacement reads only new rows; point before replacement does not match.
  const afterScope = new JournalSqlScope(db, PREVIEW_TARGET.sessionId, PREVIEW_TARGET.epoch)
  expect(
    readJournalDomainBotMemorySources(afterScope, afterReplace).places.map((p) => p.place)
  ).toEqual(['Slack, Carol'])
  expect(afterScope.work.rows).toBe(1)

  const beforeScope = new JournalSqlScope(db, PREVIEW_TARGET.sessionId, PREVIEW_TARGET.epoch)
  expect(
    readJournalDomainBotMemorySources(beforeScope, beforeReplace).places.map((p) => p.place)
  ).toEqual(['Slack, Alice', 'Slack, Carol'])

  // A second context boundary change makes the saved point stale again.
  db.prepare('UPDATE journal_chat_state SET context_boundary=? WHERE session_id=?').run(
    afterReplace.sequence + 10,
    PREVIEW_TARGET.sessionId
  )
  const staleScope = new JournalSqlScope(db, PREVIEW_TARGET.sessionId, PREVIEW_TARGET.epoch)
  expect(
    readJournalDomainBotMemorySources(staleScope, afterReplace).places.map((p) => p.place)
  ).toEqual(['Slack, Alice', 'Slack, Carol'])
  expect(staleScope.work.rows).toBe(2)
})

// #53792: an upgraded journal can lack the dedicated outline index.
it('skips tool rows when reading an outline on an upgraded journal', async () => {
  db.exec('DROP INDEX journal_items_outline_source')
  const read = () => previewJournalReads(db).conversationOutline(1024)
  expect(await planOf('SELECT outline_source_json', read)).toContain('journal_items_send_place')
})

it('reads scoped turn statuses by turn instead of walking the chat', async () => {
  const read = () => {
    const scope = new JournalSqlScope(db, PREVIEW_TARGET.sessionId, PREVIEW_TARGET.epoch)
    return readJournalSqlTurnFailure(new JournalSqlStatusContext(scope), 0, null, {
      itemId: 'turn-1'
    })
  }
  expect(await planOf("kind='status' AND turn_item_id=?", read, 'turn-1', 128)).toContain(
    'journal_items_stop_turn (session_id=? AND epoch=? AND turn_item_id=?)'
  )
})

// Bot status reads skip agent mail via journal_items_person_prompt instead of walking prompts.
it('reads bot latest request from journal_items_person_prompt without agent mail', async () => {
  db.exec(JOURNAL_ASYNC_QUESTION_INDEXES)
  runJournalTransaction(db, () => {
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 'u-person',
        sequence: 1,
        revision: 1,
        observedAt: 1,
        turnScope: { kind: 'thread' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'deploy status' }] }
      },
      ordinal: 1,
      hidden: false,
      ownerFence: 1
    })
    for (let i = 1; i <= 40; i++) {
      writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
        item: {
          itemId: `mail-${i}`,
          sequence: i + 1,
          revision: 1,
          observedAt: i + 1,
          turnScope: { kind: 'thread' },
          body: {
            kind: 'message',
            role: 'user',
            from: { kind: 'agent', senders: [], orchestration: null },
            blocks: [{ type: 'text', text: `mail ${i}` }]
          }
        },
        ordinal: i + 1,
        hidden: false,
        ownerFence: 1
      })
    }
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 't-41',
        sequence: 42,
        revision: 1,
        observedAt: 42,
        turnScope: { kind: 'thread' },
        body: {
          kind: 'turn',
          turnId: 't-41',
          userItemId: 'mail-40',
          state: 'completed',
          outcome: 'success',
          completedAt: 42
        }
      },
      ordinal: 42,
      hidden: false,
      ownerFence: 1
    })
  })

  const botStatusRead = () => {
    const scope = new JournalSqlScope(db, PREVIEW_TARGET.sessionId, PREVIEW_TARGET.epoch)
    const status = readJournalSqlRequestStatus(new JournalSqlStatusContext(scope), 1, true)
    return { status, rows: scope.work.rows }
  }
  const plan = await planOf("json_extract(payload_json,'$.body.from')", botStatusRead, 41, 0, 41, 1)
  expect(plan).toContain(
    'journal_items_person_prompt (session_id=? AND epoch=? AND (sequence,sequence_index,ordinal)<(?,?,?))'
  )
  const withPerson = botStatusRead()
  expect(withPerson.status.botLatestRequest).toEqual({ from: 'person', text: 'deploy status' })
  expect(withPerson.rows).toBeLessThanOrEqual(12)

  db.prepare('DELETE FROM journal_items WHERE item_id=?').run('u-person')
  const mailOnly = botStatusRead()
  expect(mailOnly.status.botLatestRequest).toBeNull()
  expect(mailOnly.rows).toBeLessThanOrEqual(12)
})

// Upgraded databases already carry sqlite_stat1 before additive partial indexes are created.
it('pins async-question and person-prompt indexes when sqlite_stat1 predates them', async () => {
  runJournalTransaction(db, () => {
    const insertState = db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES(?,'workspace','e')`
    )
    const insertItem = db.prepare(
      `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
        hidden,root,kind,message_role,prompt,command_entry,payload_json) VALUES(?,'e',?,?,1,?,0,1,0,1,'message',?,?,0,'{}')`
    )
    for (let i = 0; i < 20; i++) {
      const sid = `seed-${i}`
      insertState.run(sid)
      insertItem.run(sid, 'u1', 1, 1, 'user', 1)
      insertItem.run(sid, 'a1', 2, 2, 'assistant', 0)
    }
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 'u-person',
        sequence: 1,
        revision: 1,
        observedAt: 1,
        turnScope: { kind: 'thread' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'deploy status' }] }
      },
      ordinal: 1,
      hidden: false,
      ownerFence: 1
    })
    for (let i = 1; i <= 5; i++) {
      writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
        item: {
          itemId: `mail-${i}`,
          sequence: i + 1,
          revision: 1,
          observedAt: i + 1,
          turnScope: { kind: 'thread' },
          body: {
            kind: 'message',
            role: 'user',
            from: { kind: 'agent', senders: [], orchestration: null },
            blocks: [{ type: 'text', text: `mail ${i}` }]
          }
        },
        ordinal: i + 1,
        hidden: false,
        ownerFence: 1
      })
    }
    writeJournalDomainCurrentItem(db, PREVIEW_TARGET, {
      item: {
        itemId: 't-6',
        sequence: 7,
        revision: 1,
        observedAt: 7,
        turnScope: { kind: 'thread' },
        body: {
          kind: 'turn',
          turnId: 't-6',
          userItemId: 'mail-5',
          state: 'completed',
          outcome: 'success',
          completedAt: 7
        }
      },
      ordinal: 7,
      hidden: false,
      ownerFence: 1
    })
  })
  db.exec('ANALYZE')
  db.exec(JOURNAL_ASYNC_QUESTION_INDEXES)

  const asyncQuestionPlan = await planOf(
    JOURNAL_ASYNC_QUESTION_ROWS,
    () =>
      readJournalSqlOpenAsyncQuestion(
        new JournalSqlStatusContext(
          new JournalSqlScope(db, PREVIEW_TARGET.sessionId, PREVIEW_TARGET.epoch)
        ),
        0
      ),
    128
  )
  expect(asyncQuestionPlan).toContain('journal_items_async_question (session_id=? AND epoch=?)')
  expect(asyncQuestionPlan).not.toContain('journal_items_status_assistant')
  expect(asyncQuestionPlan).not.toContain('journal_items_visible_position')

  const personPromptPlan = await planOf(
    "json_extract(payload_json,'$.body.from')",
    () =>
      readJournalSqlRequestStatus(
        new JournalSqlStatusContext(
          new JournalSqlScope(db, PREVIEW_TARGET.sessionId, PREVIEW_TARGET.epoch)
        ),
        1,
        true
      ),
    6,
    0,
    6,
    1
  )
  expect(personPromptPlan).toContain(
    'journal_items_person_prompt (session_id=? AND epoch=? AND (sequence,sequence_index,ordinal)<(?,?,?))'
  )
  expect(personPromptPlan).not.toContain('journal_items_status_prompt')
})
