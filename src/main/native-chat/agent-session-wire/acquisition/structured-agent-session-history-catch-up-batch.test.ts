import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { journalLifecycleItemMutation } from '../../agent-session-journal/writing/journal-lifecycle-mutation'
import { parseJournalHistoryMutations } from '../../agent-session-journal/writing/journal-writer-step'
import { createHistoryCatchUpBatch } from './structured-agent-session-history-catch-up-batch'

describe('history catch-up batch', () => {
  // The writer gets strings instead of a cloned object graph; the settlement ID (retry dedupe)
  // and byte reservation must stay what re-serializing the objects gave.
  it('hands the writer each mutation as JSON, under the same settlement ID and reservation', () => {
    const batch = createHistoryCatchUpBatch()
    const identity = (recordId: string) => ({
      provider: 'legacy' as const,
      agent: 'pi',
      sessionId: 'session.jsonl',
      recordId
    })
    const revised = journalLifecycleItemMutation(
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE, echoOf: null },
      identity('entry-1'),
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'héllo' }] }
    )
    const added = journalLifecycleItemMutation(
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE },
      identity('entry-2'),
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'done ✓' }] }
    )
    batch.revise(revised, { canonicalItemId: 'legacy:pi:session.jsonl:entry-1', revision: 3 })
    batch.push(added)
    const plan = batch.finish('pi-history-import', ['epoch-1', 'session.jsonl'])
    expect(parseJournalHistoryMutations(plan.serializedMutations)).toEqual([revised, added])
    const expectedItems = [
      {
        canonicalItemId: 'legacy:pi:session.jsonl:entry-1',
        revision: 3,
        key: agentJournalItemKey(revised.identity)
      }
    ]
    const mutations = [revised, added]
    const digest = createHash('sha256')
      .update(JSON.stringify([['epoch-1', 'session.jsonl'], expectedItems, mutations]))
      .digest('hex')
    const settlementId = `pi-history-import:${digest}`
    expect(plan.settlementId).toBe(settlementId)
    expect(plan.reservedBytes).toBe(
      Buffer.byteLength(JSON.stringify({ settlementId, mutations, expectedItems }), 'utf8') + 512
    )
  })
})
