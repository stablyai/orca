// bun --conditions=orca-source seed.ts ROOT DB CHATS TURNS SEED: a synthetic chat journal in the app's own format.
const [, , root, db, chats, turns, seed] = process.argv
const f = await import(
  `${root}/src/main/ai-vault/scanners/orca-journal/session-scanner-orca-journal-seed.test-fixture.ts`
)
const Database = (await import(`${root}/src/main/sqlite/sync-database.ts`)).default
const setup = new Database(db)
setup.pragma('journal_mode = WAL')
setup.close()
let s = Number(seed)
const r = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648
const W = 'terminal reattach worktree index cursor publish relay daemon snapshot because stale session'.split(' ')
const text = (n: number) => Array.from({ length: n }, () => W[Math.floor(r() * W.length)]).join(' ')
f.seedJournalDb(
  db,
  Array.from({ length: Number(chats) }, (_, c) => ({
    record: f.makeRecord({ sessionId: `chat-${c}`, provider: 'claude', workspaceId: `w-${c % 5}` }),
    lastActivityAt: 1_775_000_000_000 + c * 1000,
    lastSequence: Number(turns) * 2,
    messages: Array.from({ length: Number(turns) * 2 }, (_, i) => ({
      itemId: `m-${i}`,
      ordinal: i + 1,
      role: i % 2 ? 'assistant' : 'user',
      text: i % 2 ? `${text(120)}\n\n\`\`\`ts\n${text(30)}\n\`\`\`` : text(20)
    }))
  }))
)

const { migrateJournalDomainSchema } = await import(`${root}/src/main/native-chat/agent-session-journal/database/journal-domain-migrations.ts`)
const again = new Database(db)
again.pragma('user_version = 2')
migrateJournalDomainSchema(again)
again.close()
