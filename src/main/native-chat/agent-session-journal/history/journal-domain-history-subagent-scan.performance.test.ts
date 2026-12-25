import { expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_INITIAL_HISTORY_LIMIT } from '../../../../shared/agent-session/agent-session-wire'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import {
  HYDRATE_HISTORY_TURN_TARGET,
  selectJournalDomainHistoryWindow
} from './journal-domain-history-window'

const target = { sessionId: 'chat', epoch: 'epoch' }
const TURN_SPAN = 20

/** Turns of one turn row and nine replies each, plus subagent rows at the given turns back. */
function openJournal(turns: number, subagents: readonly { turnsBack: number; index: number }[]) {
  const slot = (turnsBack: number, index: number) =>
    (turns - 1 - turnsBack) * TURN_SPAN + 11 + index
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',?,1)`).run(turns * TURN_SPAN)
  const write = (itemId: string, sequence: number, body: AgentJournalItemBody) => {
    const item: AgentJournalRenderItem = {
      itemId,
      revision: 1,
      sequence,
      observedAt: sequence,
      body,
      turnScope: { kind: 'thread' }
    }
    writeJournalDomainCurrentItem(db, target, { item, hidden: false, ownerFence: 1 })
  }
  runJournalTransaction(db, () => {
    for (let t = 0; t < turns; t += 1) {
      const base = t * TURN_SPAN
      write(`turn-${t}`, base + 1, {
        kind: 'turn',
        turnId: `turn-${t}`,
        state: 'completed',
        userItemId: `user-${t}`
      })
      for (let r = 0; r < 9; r += 1) {
        write(`reply-${t}-${r}`, base + 2 + r, {
          kind: 'message',
          role: 'assistant',
          state: 'completed',
          blocks: [{ type: 'text', text: 'reply' }]
        })
      }
    }
    for (const { turnsBack, index } of subagents) {
      const sequence = slot(turnsBack, index)
      write(`subagent-${sequence}`, sequence, {
        kind: 'message',
        role: 'assistant',
        state: 'completed',
        blocks: [
          {
            type: 'subagent',
            id: `agent-${sequence}`,
            label: 'helper',
            state: 'completed',
            groupId: 'g'
          }
        ]
      })
    }
  })
  return db
}

function hydrateWindow(db: Database.Database) {
  let headersRead = 0
  const prepare = db.prepare.bind(db)
  const spy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
    const statement = prepare(sql)
    if (sql.includes('AS bounded_exact')) {
      const iterate = statement.iterate.bind(statement)
      vi.spyOn(statement, 'iterate').mockImplementation(function* (...args) {
        for (const row of iterate(...args)) {
          headersRead += 1
          yield row
        }
      })
    }
    return statement
  })
  try {
    const window = selectJournalDomainHistoryWindow(
      db,
      'session_id=? AND epoch=? AND hidden=0',
      ['chat', 'epoch'],
      Number.MAX_SAFE_INTEGER,
      AGENT_SESSION_INITIAL_HISTORY_LIMIT,
      [],
      undefined,
      HYDRATE_HISTORY_TURN_TARGET
    )
    return { headersRead, oldest: window.at(-1)!.sequence, rows: window.length }
  } finally {
    spy.mockRestore()
  }
}

// PR #72221: a hydrate read with subagent rows scanned the whole 1,000-header cap instead of stopping near its ten-turn window.
it('reads hydrate headers within twice the window whatever the journal size', () => {
  for (const turns of [120, 1200]) {
    const read = (subagents: readonly { turnsBack: number; index: number }[]) => {
      const db = openJournal(turns, subagents)
      try {
        const { headersRead, oldest, rows } = hydrateWindow(db)
        return { headersRead, turnsBack: turns - 1 - Math.floor(oldest / TURN_SPAN), rows }
      } finally {
        db.close()
      }
    }
    // Ten turns of ten rows plus one lookahead row.
    expect(read([])).toMatchObject({ headersRead: 101, rows: 100 })
    // A group inside the window reads on to twice the window, then keeps only the window.
    expect(read([0, 1, 2].map((index) => ({ turnsBack: 0, index })))).toMatchObject({
      headersRead: 207,
      rows: 103
    })
    // A group whose older member sits ten turns below the window: the scan reaches it and keeps it.
    expect(
      read([
        { turnsBack: 0, index: 0 },
        { turnsBack: 20, index: 0 }
      ])
    ).toMatchObject({ headersRead: 203, turnsBack: 20, rows: 202 })
  }
})
