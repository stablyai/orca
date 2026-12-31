import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { runJournalTransaction } from '../database/journal-database'
import { settleJournalRetirePending } from '../database/journal-retire-pending'
import { reclaimJournalDomainPage } from './journal-domain-page-reclaim'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { markJournalChatForgotten } from './journal-forgotten-chats'

it('never skips a sweep while a retired head or forgotten chat awaits cleanup', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    const reclaim = () => runJournalTransaction(db, reclaimJournalDomainPage)
    expect(reclaim()).toMatchObject({ sweepEmpty: true })
    db.exec(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch)
      VALUES('chat','workspace','current')`)
    expect(reclaim()).toMatchObject({ sweepEmpty: false })

    settleJournalRetirePending(db, 'chat', 1)
    expect(reclaim()).toMatchObject({ sweepEmpty: true })
    markJournalChatForgotten(db, 'gone')
    expect(reclaim()).toMatchObject({ sweepEmpty: false })
  } finally {
    db.close()
  }
})
