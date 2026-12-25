import { describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalPromptCancelCause,
  AgentJournalResolution
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import { journalSqlReads } from '../journal-sql-reads'
import { readJournalSqlPoint } from '../journal-sql-point-read'
import { applyJournalDomainPromptDelivered } from '../dispatch/journal-domain-prompt-delivered'

const target = { sessionId: 'chat', epoch: 'epoch' }
const key = (clientMessageId: string) => agentJournalItemKey({ provider: 'orca', clientMessageId })

const pending: AgentJournalResolution = {
  state: 'pending',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
}
const resolved: AgentJournalResolution = {
  state: 'resolved',
  selectedOptionId: 'a',
  resolvedBy: 'phone',
  resolvedAt: 1
}
const cancelled = (cancelCause: AgentJournalPromptCancelCause): AgentJournalResolution => ({
  state: 'cancelled',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: 1,
  cancelCause
})

type Row = { itemId: string; body: AgentJournalItemBody }

const ask = (
  clientMessageId: string,
  question: string,
  resolution: AgentJournalResolution
): Row => ({
  itemId: key(clientMessageId),
  body: { kind: 'question', question, options: [{ id: 'a', label: 'A' }], resolution }
})
// What performPrompt appends when the provider handoff throws after the answer was saved.
const undelivered = (clientMessageId: string): Row => ({
  itemId: key(`${key(clientMessageId)}#delivery`),
  body: {
    kind: 'status',
    ...agentSessionFailureWords(agentSessionFailureFact('answerUnconfirmed'), { surface: 'row' })
  }
})

/** `delivered` names the asks whose replies the agent's transport took, marked as the writer does. */
function asksOf(
  rows: readonly Row[],
  limit = 20,
  delivered: readonly string[] = [],
  db = new Database(':memory:')
) {
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',?,1)`).run(rows.length + 1)
  runJournalTransaction(db, () => {
    for (const [index, row] of rows.entries()) {
      writeJournalDomainCurrentItem(db, target, {
        item: {
          itemId: row.itemId,
          revision: 1,
          sequence: index + 1,
          observedAt: index + 1,
          body: row.body
        },
        hidden: false,
        ownerFence: 1
      })
    }
  })
  runJournalTransaction(db, () =>
    applyJournalDomainPromptDelivered(
      db,
      target,
      { delivered: delivered.map(key), options: { fence: 1, turnScope: { kind: 'thread' } } },
      100
    )
  )
  return journalSqlReads({ point: async (request) => readJournalSqlPoint(db, request) }, 'chat')
    .botAsks(limit)
    .then((asks) => asks.map(({ question, state }) => [question, state]))
}

describe('bot asks', () => {
  it('tells answered from answered-not-delivered and cancelled', async () => {
    expect(
      await asksOf([
        // Saved before hosts recorded why a prompt was cancelled.
        ask('claude-prompt:s:0', 'Old one?', { ...pending, state: 'cancelled', resolvedAt: 1 }),
        ask('claude-prompt:s:1', 'Ship it?', resolved),
        ask('claude-prompt:s:2', 'Rename it?', resolved),
        undelivered('claude-prompt:s:2'),
        ask('claude-prompt:s:3', 'Keep the fade?', cancelled('dismissed')),
        ask('claude-prompt:s:4', 'Which branch?', pending)
      ])
    ).toEqual([
      ['Which branch?', 'pending'],
      ['Keep the fade?', 'cancelled:dismissed'],
      ['Rename it?', 'answered-not-delivered'],
      ['Ship it?', 'answered'],
      ['Old one?', 'cancelled']
    ])
  })

  it('reads a Codex request as one ask, never delivered when a question went unanswered', async () => {
    expect(
      await asksOf([
        ask('codex-prompt:t:call_1:q1', 'Target?', resolved),
        ask('codex-prompt:t:call_1:q2', 'Notes?', resolved),
        ask('codex-prompt:t:call_2:q1', 'Region?', resolved),
        ask('codex-prompt:t:call_2:q2', 'Size?', cancelled('turnEnded')),
        ask('codex-prompt:t:call_3:q1', 'Retry?', resolved),
        ask('codex-prompt:t:call_3:q2', 'Why?', pending)
      ])
    ).toEqual([
      ['Retry?', 'pending'],
      ['Region?', 'answered-not-delivered'],
      ['Target?', 'answered']
    ])
  })

  it('keeps each MCP form its own ask', async () => {
    expect(
      await asksOf([
        ask('codex-prompt:t:mcp-elicitation:relay:r:101', 'Token?', resolved),
        ask('codex-prompt:t:mcp-elicitation:relay:r:102', 'Scope?', cancelled('dismissed'))
      ])
    ).toEqual([
      ['Scope?', 'cancelled:dismissed'],
      ['Token?', 'answered']
    ])
  })

  it('reaches question rows through the kind index, never the rest of the chat', async () => {
    const db = new Database(':memory:')
    const prepare = vi.spyOn(db, 'prepare')
    await asksOf([ask('claude-prompt:s:1', 'Ship it?', resolved)], 20, [], db)
    const sql = prepare.mock.calls.map(([text]) => text).find((text) => text.includes("'question'"))
    const binds = Array.from({ length: sql?.split('?').length ?? 1 }, () => 0).slice(1)
    expect(db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds)).toEqual([
      expect.objectContaining({
        detail: expect.stringMatching(
          /USING INDEX journal_items_kind \(session_id=\? AND epoch=\? AND kind=\? AND ordinal<\?\)/
        )
      })
    ])
  })

  it('reads an answer as delivered only once every question of its ask was handed off', async () => {
    expect(
      await asksOf(
        [
          ask('claude-prompt:s:1', 'Ship it?', resolved),
          ask('claude-prompt:s:2', 'Rename it?', resolved),
          ask('codex-prompt:t:call_1:q1', 'Target?', resolved),
          ask('codex-prompt:t:call_1:q2', 'Notes?', resolved),
          ask('codex-prompt:t:call_2:q1', 'Region?', resolved),
          ask('codex-prompt:t:call_2:q2', 'Size?', pending),
          ask('claude-prompt:s:3', 'Keep the fade?', cancelled('dismissed'))
        ],
        20,
        [
          'claude-prompt:s:1',
          'codex-prompt:t:call_1:q1',
          'codex-prompt:t:call_1:q2',
          // Neither a held answer nor a cancelled card takes the mark.
          'codex-prompt:t:call_2:q2',
          'claude-prompt:s:3'
        ]
      )
    ).toEqual([
      ['Keep the fade?', 'cancelled:dismissed'],
      ['Region?', 'pending'],
      ['Target?', 'answered-delivered'],
      ['Rename it?', 'answered'],
      ['Ship it?', 'answered-delivered']
    ])
  })

  it('stops at the limit, counting a Codex request once', async () => {
    expect(
      await asksOf(
        [
          ask('claude-prompt:s:1', 'Oldest?', resolved),
          ask('codex-prompt:t:call_1:q1', 'First?', resolved),
          ask('codex-prompt:t:call_1:q2', 'Second?', resolved),
          ask('claude-prompt:s:2', 'Newest?', cancelled('restarted'))
        ],
        2
      )
    ).toEqual([
      ['Newest?', 'cancelled:restarted'],
      ['First?', 'answered']
    ])
  })
})
