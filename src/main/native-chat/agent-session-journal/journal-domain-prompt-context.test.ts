import { runJournalTransaction } from './database/journal-database'
import { expect, it } from 'vitest'
import { agentSessionCompactionRow } from '../../../shared/agent-session/conversation-context/agent-session-compaction'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { applyJournalDomainItem } from './journal-domain-item'
import {
  previewJournalDatabase,
  previewJournalReads,
  PREVIEW_TARGET
} from './journal-preview-rows.test-support'

it('retains the latest root compaction across replay, excludes other sessions and resets at clear without exposing bodies', async () => {
  const db = previewJournalDatabase()
  const write = (id: string, body: AgentJournalItemBody, at: number, sessionId = 'chat') =>
    runJournalTransaction(db, () =>
      applyJournalDomainItem(
        db,
        { ...PREVIEW_TARGET, sessionId },
        {
          kind: 'item',
          identity: { provider: 'orca', clientMessageId: id },
          body,
          options: { turnScope: { kind: 'thread' }, fence: 1 }
        },
        at
      )
    )
  try {
    write(
      'first',
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'PRIVATE_PROMPT_BODY' }] },
      100
    )
    write('compact-one', agentSessionCompactionRow(), 1000)
    write('compact-two', agentSessionCompactionRow(), 2000)
    write('compact-one', { ...agentSessionCompactionRow(), text: 'Replayed old compaction' }, 2500)
    write('subagent', agentSessionCompactionRow(), 2700)
    db.prepare("UPDATE journal_items SET root=0 WHERE item_id='orca:subagent'").run()
    db.prepare(
      "INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence) VALUES('foreign','workspace','epoch',1,1)"
    ).run()
    write('foreign', agentSessionCompactionRow(), 2900, 'foreign')
    const reads = previewJournalReads(db)
    expect(await reads.promptContext()).toEqual({
      epoch: 'epoch',
      first: { itemId: 'orca:first', observedAt: 100 },
      compaction: { itemId: 'orca:compact-two', observedAt: 2000 }
    })
    write(
      'clear',
      {
        kind: 'status',
        text: 'Context cleared',
        contextClear: { operationId: 'clear-operation', afterFence: 1, clearedAt: 3000 }
      },
      3000
    )
    expect(await reads.promptContext()).toEqual({
      epoch: 'epoch',
      first: { itemId: 'orca:first', observedAt: 100 },
      compaction: null
    })
    write('compact-three', agentSessionCompactionRow(), 4000)
    expect(await reads.promptContext()).toEqual({
      epoch: 'epoch',
      first: { itemId: 'orca:first', observedAt: 100 },
      compaction: { itemId: 'orca:compact-three', observedAt: 4000 }
    })
  } finally {
    db.close()
  }
})
