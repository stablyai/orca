import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  claudeTurnEndForResult,
  claudeTurnLifecycleItem,
  claudeTurnLifecycleIdentity
} from '../../claude/structured/turns/claude-turn-lifecycle-item'
import Database from '../../sqlite/sync-database'
import { runJournalTransaction } from './database/journal-database'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { journalSqlReads } from './journal-sql-reads'
import { readJournalSqlPoint } from './journal-sql-point-read'

it('attributes a measured turn once, including when a single wake carries mixed mail', async () => {
  const db = new Database(':memory:')
  try {
    const target = { sessionId: 'chat', epoch: 'epoch' }
    const message: AgentJournalItemBody = { kind: 'message', role: 'user', blocks: [] }
    migrateJournalDomainSchema(db)
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',20,1)`).run()
    const tokenUsage = {
      input_tokens: 11,
      cache_creation_input_tokens: 20,
      cache_read_input_tokens: 30,
      output_tokens: 7
    }
    const mixed: AgentJournalItemBody = {
      ...message,
      from: {
        kind: 'agent',
        senders: [
          {
            party: { address: 'worker', terminalHandle: 'worker', orcaSessionId: null },
            name: 'Worker',
            relation: 'worker'
          },
          {
            party: { address: 'scheduler', terminalHandle: null, orcaSessionId: null },
            name: 'Scheduler',
            bot: true
          }
        ],
        orchestration: null
      }
    }
    let sequence = 0
    runJournalTransaction(db, () => {
      const write = (itemId: string, body: AgentJournalItemBody) =>
        writeJournalDomainCurrentItem(db, target, {
          item: { itemId, sequence: ++sequence, revision: 1, observedAt: sequence, body },
          hidden: false,
          ownerFence: 1
        })
      for (const [name, opener, completedAt, usage] of [
        ['outside-range', message, 99, tokenUsage],
        ['direct', message, 100, tokenUsage],
        ['mail', mixed, 101, tokenUsage],
        [
          'item',
          { ...message, itemOwner: { botId: 'bot-1', name: 'Helper Bot' } },
          102,
          tokenUsage
        ],
        ['unmeasured', message, 102, undefined]
      ] as const) {
        const userItemId = agentJournalItemKey({ provider: 'orca', clientMessageId: name })
        write(userItemId, opener)
        const { identity, body } = claudeTurnLifecycleItem(
          { sessionId: target.sessionId, turnId: name, userItemId, startedAt: completedAt - 1 },
          claudeTurnEndForResult({ subtype: 'success', usage }, completedAt)
        )
        write(agentJournalItemKey(identity), body)
      }
    })
    const readers: Parameters<typeof journalSqlReads>[0] = {
      point: async (request) => readJournalSqlPoint(db, request)
    }
    const reads = journalSqlReads(readers, 'chat')
    expect(await reads.botWakeUsage({ from: 100, until: 110, lookAround: false })).toEqual({
      unmeasuredTurns: 1,
      rows: [
        {
          source: 'item',
          detail: null,
          wakes: 1,
          usage: {
            inputTokens: 11,
            cacheCreationInputTokens: 20,
            cacheReadInputTokens: 30,
            outputTokens: 7
          }
        },
        {
          source: 'combined',
          detail: null,
          wakes: 1,
          usage: {
            inputTokens: 11,
            cacheCreationInputTokens: 20,
            cacheReadInputTokens: 30,
            outputTokens: 7
          }
        },
        {
          source: 'message',
          detail: null,
          wakes: 1,
          usage: {
            inputTokens: 11,
            cacheCreationInputTokens: 20,
            cacheReadInputTokens: 30,
            outputTokens: 7
          }
        }
      ]
    })
    // Copying history into a fork must not charge the child for the copied turns.
    const afterFork = await reads.botWakeUsage({
      from: 100,
      until: 110,
      lookAround: false,
      inheritedThrough: agentJournalItemKey(claudeTurnLifecycleIdentity(target.sessionId, 'direct'))
    })
    expect(afterFork?.rows.map(({ source }) => source)).toEqual(['item', 'combined'])
    expect(
      await journalSqlReads(readers, 'unconverted').botWakeUsage({
        from: 100,
        until: 110,
        lookAround: false
      })
    ).toBeNull()
  } finally {
    db.close()
  }
})
