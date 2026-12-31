import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import Database from '../../../sqlite/sync-database'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { runJournalTransaction } from '../database/journal-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import { readJournalSqlCurrentWork } from './journal-sql-current-work'
import { readJournalSqlWorkState } from './journal-sql-work-read'

const target = { sessionId: 'chat', epoch: 'epoch' }
const said = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

it.each([
  ['the message that opened it', 'ada', undefined],
  ["that message's own id at the provider", 'ada-echo', undefined],
  ['a later message sent into the turn before', 'sam', 'sam'],
  ['that later message’s own id at the provider', 'sam-echo', 'sam']
])('knows a running turn begun by %s', (_name, begunBy, other) => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.exec(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',0,1)`)
    const write = (itemId: string, sequence: number, body: AgentJournalItemBody, within?: string) =>
      runJournalTransaction(db, () =>
        writeJournalDomainCurrentItem(db, target, {
          item: {
            itemId,
            sequence,
            revision: 1,
            observedAt: sequence,
            turnScope: within ? { kind: 'turn', turnItemId: within } : { kind: 'thread' },
            body
          },
          hidden: false,
          ownerFence: 1
        })
      )
    write('ada', 1, said('Count the shelves'))
    db.exec(`INSERT INTO journal_item_aliases(session_id,epoch,provider_item_id,item_id)
      VALUES('chat','epoch','ada-echo','ada'),('chat','epoch','sam-echo','sam')`)
    write('turn-1', 2, { kind: 'turn', turnId: 't1', state: 'completed', outcome: 'success' })
    write('sam', 3, said('Order 50'), 'turn-1')
    write('turn-2', 4, { kind: 'turn', turnId: 't2', userItemId: begunBy, state: 'running' })
    const authority = {
      handle: 'handle',
      record: null,
      child: { fence: 1 },
      handingOver: [],
      continuingUnadmitted: [],
      finalizing: [],
      openedThrough: { epoch: 'epoch', sequence: 0 },
      operationalRevision: 0
    }
    const context = new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch'))
    context.prepareWork()
    const work = readJournalSqlWorkState(
      context,
      readJournalSqlCurrentWork(context, authority),
      authority
    )
    expect([
      work.activeTurn?.turnId,
      work.activeTurnOpener?.itemId,
      work.activeTurnBegunBy?.itemId
    ]).toEqual(['t2', 'ada', other])
  } finally {
    db.close()
  }
})
