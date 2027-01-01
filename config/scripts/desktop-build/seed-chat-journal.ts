// Run by Bun: writes a synthetic chat journal that the order recorder reads through the chat host.
import {
  makeRecord,
  seedJournalDb
} from '../../../src/main/ai-vault/scanners/orca-journal/session-scanner-orca-journal-seed.test-fixture'
import {
  JOURNAL_DOMAIN_SCHEMA_VERSION,
  migrateJournalDomainSchema
} from '../../../src/main/native-chat/agent-session-journal/database/journal-domain-migrations'
import Database from '../../../src/main/sqlite/sync-database'

const databasePath = process.argv[2]
if (!databasePath) {
  throw new Error('Usage: seed-chat-journal.ts <database>')
}
seedJournalDb(
  databasePath,
  ['chat-0', 'chat-1'].map((sessionId) => ({
    record: makeRecord({ sessionId, provider: 'claude', workspaceId: 'workspace' }),
    lastActivityAt: 1_775_000_000_000,
    lastSequence: 80,
    messages: Array.from({ length: 80 }, (_, index) => ({
      itemId: `message-${index}`,
      ordinal: index + 1,
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `Reattach the terminal ${index}\n\n\`\`\`ts\nconst cursor = ${index}\n\`\`\``
    }))
  }))
)
const db = new Database(databasePath)
db.pragma('journal_mode = WAL')
// The fixture writes the first schema without its version; this adds the newer columns and tables.
db.pragma(`user_version = ${JOURNAL_DOMAIN_SCHEMA_VERSION}`)
migrateJournalDomainSchema(db)
db.close()
