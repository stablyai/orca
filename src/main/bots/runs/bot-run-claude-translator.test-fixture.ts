import { createClaudeJournalTranslator } from '../../claude/structured/journal/claude-structured-journal-translation'
import { readJournalDomainClaudeIdentities } from '../../native-chat/agent-session-journal/provider-history/journal-sql-claude-identities'
import type { openRunJournal } from './bot-run-background-work.test-fixture'

/** A translator that knows only what the journal has saved, as after Orca restarts. */
export function openRunTranslator(
  { db, epoch, writeItem }: ReturnType<typeof openRunJournal>,
  sessionId: string
) {
  const snapshot = {
    ...readJournalDomainClaudeIdentities(db, [sessionId, epoch]),
    threadGoal: { goal: null, row: null }
  }
  return createClaudeJournalTranslator({
    sink: {
      appendItem: (id, body, opts) => writeItem(id, body, opts),
      appendTombstone: () => {},
      publish: () => {},
      journalSnapshot: () => snapshot
    }
  })
}
