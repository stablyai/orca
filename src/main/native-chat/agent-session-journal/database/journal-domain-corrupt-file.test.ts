import { execFileSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setEnvironmentData } from 'node:worker_threads'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { markJournalChatForgotten } from '../maintenance/journal-forgotten-chats'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from './journal-domain-database'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from './journal-domain-schema'
import type * as SavedChats from './journal-database-saved-chats'
import {
  JOURNAL_HOST_START,
  journalDamageMarkPath,
  journalDatabasePath,
  journalDomainDatabasePath
} from './journal-host-database'
import {
  createAgentSessionRecordTablesSql,
  createJournalTablesSql
} from './journal-database-schema'

type Step = 'after the lock' | 'after the copy' | 'before the last check' | 'before the swap'

const disk = vi.hoisted(
  (): {
    free: number | null
    failRename: RegExp | null
    failMark: boolean
    folder: string
    failFolderSync: number
    done: string[]
    at: (step: Step) => void
  } => ({
    free: null,
    failRename: null,
    failMark: false,
    folder: '',
    failFolderSync: 0,
    done: [],
    at: () => {}
  })
)

vi.mock('./journal-database-saved-chats', async (importOriginal) => ({
  ...(await importOriginal<typeof SavedChats>()),
  JOURNAL_BUSY_TIMEOUT_MS: 50
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const names = new Map<number, string>()
  const shortName = (path: string) =>
    path === disk.folder ? 'folder' : (path.split(/[\\/]/).pop() ?? '').replace(/\d{13}/, 'time')
  return {
    ...actual,
    statfsSync: (path: string) =>
      disk.free === null ? actual.statfsSync(path) : { bavail: disk.free, bsize: 1 },
    writeFileSync: (file: string | number, data: string | Uint8Array, options?: object) => {
      if (disk.failMark && String(file).endsWith('.damaged')) {
        throw Object.assign(new Error('ENOSPC: injected'), { code: 'ENOSPC' })
      }
      actual.writeFileSync(file, data, options)
    },
    openSync: (path: string, flags: string, mode?: number) => {
      const handle = actual.openSync(path, flags, mode)
      names.set(handle, shortName(path))
      if (path.endsWith('repaired.db') || (flags === 'r+' && path.endsWith('domain.db'))) {
        disk.at(flags === 'r+' ? 'after the lock' : 'after the copy')
      }
      return handle
    },
    fsyncSync: (handle: number) => {
      disk.done.push(`sync ${names.get(handle)}`)
      if (names.get(handle) === 'folder') {
        const nth = disk.done.filter((step) => step === 'sync folder').length
        if (nth === 1) {
          disk.at('before the last check')
        }
        if (nth === disk.failFolderSync) {
          throw Object.assign(new Error('EINVAL: injected'), { code: 'EINVAL' })
        }
      }
      actual.fsyncSync(handle)
    },
    ftruncateSync: (handle: number, length: number) => {
      disk.done.push(`empty ${names.get(handle)}`)
      actual.ftruncateSync(handle, length)
    },
    rmSync: (path: string, options?: object) => {
      disk.done.push(`remove ${shortName(path)}`)
      actual.rmSync(path, options)
    },
    renameSync: (from: string, to: string) => {
      disk.done.push(`rename ${shortName(from)} to ${shortName(to)}`)
      if (from.endsWith('repaired.db')) {
        disk.at('before the swap')
      }
      if (disk.failRename?.test(from)) {
        throw Object.assign(new Error('ENOSPC: injected'), { code: 'ENOSPC' })
      }
      actual.renameSync(from, to)
    }
  }
})

// The repair is off on Windows; the tests that need it to run are not for there.
const itRepairs = it.skipIf(process.platform === 'win32')

// One damaged page hid every saved chat and stopped new ones; a wrong repair could lose them for good.
const CHATS = Array.from({ length: 40 }, (_, index) => `chat-${String(index).padStart(2, '0')}`)
const PAGE_SIZE = 4096

let directory: string
let path: string

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  directory = mkdtempSync(join(tmpdir(), 'orca-chat-database-corrupt-'))
  disk.folder = realpathSync(directory)
  path = journalDomainDatabasePath(directory)
  const original = new Database(journalDatabasePath(directory))
  original.exec(createJournalTablesSql() + createAgentSessionRecordTablesSql())
  original.pragma('user_version = 4')
  original.exec(`INSERT INTO agent_session_records VALUES('deleted', '{"title":"deleted here"}')`)
  original.close()
  await initializeJournalDomainDatabase(directory)
  const { db } = openJournalDomainDatabase(path)
  const text = 'x'.repeat(900)
  for (const id of CHATS) {
    db.prepare('INSERT INTO agent_session_records(session_id, record_json) VALUES(?, ?)').run(
      id,
      JSON.stringify({ sessionId: id, location: { workspaceId: `workspace-${id}` }, text })
    )
    db.prepare(`INSERT INTO journal_chat_state(workspace_id, session_id, epoch, last_sequence, highest_fence)
      VALUES(?, ?, ?, 6, 2)`).run(`workspace-${id}`, id, `epoch-${id}`)
    for (let sequence = 1; sequence <= 6; sequence++) {
      db.prepare(`INSERT INTO journal_items(session_id, epoch, item_id, ordinal, revision, sequence,
        sequence_index, owner_fence, payload_json) VALUES(?, ?, ?, 0, 1, ?, 0, 2, ?)`).run(
        id,
        `epoch-${id}`,
        `item-${sequence}`,
        sequence,
        text
      )
      db.prepare('INSERT INTO journal_events VALUES(?, ?, ?, 1, ?)').run(
        id,
        `epoch-${id}`,
        sequence,
        text
      )
    }
  }
  db.exec(`DELETE FROM agent_session_records WHERE session_id = 'deleted'`)
  markJournalChatForgotten(db, 'deleted')
  db.close()
})

afterEach(() => {
  Object.assign(disk, {
    free: null,
    failRename: null,
    failMark: false,
    failFolderSync: 0,
    done: []
  })
  disk.at = () => {}
  setEnvironmentData(JOURNAL_HOST_START, undefined)
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

/** Overwrites one page of a table or index: its root, or the first or a middle leaf below it. */
function damagePage(name: string, page: 'root' | 'leaf' | 'middle leaf', byte = 0): void {
  const db = new Database(path)
  const root = Number(
    db.prepare('SELECT rootpage FROM sqlite_schema WHERE name = ?').get(name)?.rootpage
  )
  db.close()
  const bytes = readFileSync(path)
  let target = root
  while (page !== 'root' && bytes[(target - 1) * PAGE_SIZE] < 10) {
    const at = (target - 1) * PAGE_SIZE
    const cell = page === 'leaf' ? 0 : bytes.readUInt16BE(at + 3) >> 1
    target = bytes.readUInt32BE(at + bytes.readUInt16BE(at + 12 + cell * 2))
  }
  writeBytes((target - 1) * PAGE_SIZE, Buffer.alloc(PAGE_SIZE, byte))
}

function writeBytes(position: number, bytes: Uint8Array | number[]): void {
  const handle = openSync(path, 'r+')
  writeSync(handle, Uint8Array.from(bytes), 0, bytes.length, position)
  closeSync(handle)
}

function keptAside(): string[] {
  return readdirSync(directory).filter((name) => /\.db\.corrupt-\d+$/.test(name))
}

async function repaired(): Promise<Database.Database> {
  writeFileSync(journalDamageMarkPath(directory), '')
  await initializeJournalDomainDatabase(directory)
  const { db } = openJournalDomainDatabase(path)
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
  expect(db.pragma('foreign_key_check')).toEqual([])
  return db
}

const ids = (db: Database.Database, sql: string) =>
  db
    .prepare(sql)
    .all()
    .map((row) => Object.values(row)[0])

const marks = (db: Database.Database) =>
  ids(db, 'SELECT key FROM agent_session_store_meta ORDER BY key')

itRepairs.each([
  ['a blank page', 0],
  ['a page of 0xFF', 0xff]
])('brings back every other chat after %s in the chat list', async (_case, byte) => {
  const original = new Database(path)
  const marksBefore = marks(original)
  original.close()
  expect(marksBefore).toContain('journal.legacy-converted-by.v1')
  damagePage('agent_session_records', 'leaf', byte)
  const damaged = readFileSync(path)

  const db = await repaired()

  const readable = ids(
    db,
    `SELECT session_id FROM agent_session_records WHERE json_valid(record_json) ORDER BY rowid`
  )
  expect(readable.length).toBeGreaterThan(CHATS.length - 6)
  expect(readable).toEqual(CHATS.slice(-readable.length))
  // The lost ones stay as unreadable records with their history, never as deleted chats.
  expect(ids(db, 'SELECT session_id FROM agent_session_records ORDER BY rowid')).toEqual(CHATS)
  expect(ids(db, 'SELECT count(*) FROM journal_items')).toEqual([CHATS.length * 6])
  expect(db.pragma('user_version', { simple: true })).toBe(JOURNAL_DOMAIN_SCHEMA_VERSION)
  expect(marks(db)).toEqual(marksBefore)
  db.close()
  const [aside] = keptAside()
  expect(readFileSync(join(directory, aside)).equals(damaged)).toBe(true)
  expect(existsSync(journalDamageMarkPath(directory))).toBe(false)
  expect(readdirSync(directory).filter((name) => name.startsWith('.journal-domain'))).toEqual([])
})

itRepairs.each([
  ['sqlite_autoindex_agent_session_records_1', 'leaf'],
  ['journal_events_saved_at', 'root']
] as const)('loses nothing when only the index %s is damaged', async (name, page) => {
  damagePage(name, page)
  const db = await repaired()
  expect(
    ids(db, 'SELECT session_id FROM agent_session_records WHERE json_valid(record_json)')
  ).toHaveLength(CHATS.length)
  expect(ids(db, 'SELECT count(*) FROM journal_items')).toEqual([CHATS.length * 6])
  db.close()
})

itRepairs('rebuilds an index that names a wrong row, so the chat can be saved again', async () => {
  const save = `INSERT INTO agent_session_records(session_id, record_json) VALUES('chat-05', '{}')
    ON CONFLICT(session_id) DO UPDATE SET record_json = excluded.record_json`
  const original = new Database(path)
  const index = original
    .prepare(
      `SELECT rootpage FROM sqlite_schema WHERE name = 'sqlite_autoindex_agent_session_records_1'`
    )
    .get()
  const start = (Number(index?.rootpage) - 1) * PAGE_SIZE
  original.close()
  // The row number follows the id; no row has this one.
  const entry = readFileSync(path).indexOf('chat-05', start)
  expect(entry).toBeGreaterThan(start)
  expect(entry).toBeLessThan(start + PAGE_SIZE)
  writeBytes(entry + 'chat-05'.length, [99])
  const damaged = new Database(path)
  expect(damaged.pragma('quick_check', { simple: true })).toBe('ok')
  expect(() => damaged.exec(save)).toThrow(/malformed/)
  damaged.close()

  const db = await repaired()
  expect(
    ids(db, 'SELECT session_id FROM agent_session_records WHERE json_valid(record_json)')
  ).toEqual(CHATS)
  db.exec(save)
  expect(keptAside()).toHaveLength(1)
  db.close()
})

itRepairs('copies the rows between two damaged pages of one table', async () => {
  damagePage('journal_items', 'leaf')
  damagePage('journal_items', 'middle leaf')
  const db = await repaired()
  const [kept] = ids(db, 'SELECT count(*) FROM journal_items').map(Number)
  expect(kept).toBeLessThan(CHATS.length * 6)
  expect(kept).toBeGreaterThan(CHATS.length * 6 - 12)
  db.close()
})

itRepairs.each(['agent_session_store_meta', 'journal_items', 'journal_chat_state'])(
  'keeps every chat and never brings back a deleted one when %s is damaged',
  async (table) => {
    damagePage(table, 'leaf')
    const db = await repaired()
    expect(ids(db, 'SELECT session_id FROM agent_session_records ORDER BY rowid')).toEqual(CHATS)
    db.close()
    await initializeJournalDomainDatabase(directory)
    const again = new Database(path)
    expect(
      ids(again, `SELECT count(*) FROM agent_session_records WHERE session_id='deleted'`)
    ).toEqual([0])
    expect(ids(again, 'SELECT count(*) FROM journal_chat_state')).toEqual([CHATS.length])
    again.close()
  }
)

itRepairs.each([
  ['', CHATS],
  [' and the deletion marks', null]
])(
  'finds chats by their history, but no deleted one, when the chat list and its index%s are damaged',
  async (marksToo, expected) => {
    const original = new Database(path)
    // Deleted, but its clean-up has not run yet. No chat here has a command receipt.
    original.exec(`INSERT INTO journal_chat_state(session_id, workspace_id, epoch) VALUES('deleted', 'w', 'e');
      INSERT INTO journal_items(session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
        owner_fence, payload_json) VALUES('deleted', 'e', 'item', 0, 1, 1, 0, 1, '{}')`)
    original.close()
    damagePage('agent_session_records', 'leaf')
    damagePage('sqlite_autoindex_agent_session_records_1', 'root')
    if (marksToo) {
      damagePage('agent_session_store_meta', 'leaf')
    }
    const db = await repaired()
    const found = ids(db, 'SELECT session_id FROM agent_session_records ORDER BY session_id')
    expect(found).not.toContain('deleted')
    if (expected) {
      expect(found).toEqual(expected)
    }
    // Every message of the other chats is still there.
    expect(
      ids(
        db,
        `SELECT count(*) FROM journal_items JOIN journal_chat_state USING(session_id, epoch)
          WHERE session_id <> 'deleted' GROUP BY session_id`
      )
    ).toEqual(CHATS.map(() => 6))
    db.close()
  }
)

itRepairs('leaves a healthy database byte for byte', async () => {
  const before = readFileSync(path)
  writeFileSync(journalDamageMarkPath(directory), '')
  await initializeJournalDomainDatabase(directory)
  expect(readFileSync(path).equals(before)).toBe(true)
  expect(keptAside()).toEqual([])
  expect(existsSync(journalDamageMarkPath(directory))).toBe(false)
})

itRepairs.each([
  ['the disk has no room', () => Object.assign(disk, { free: 1024 })],
  [
    'the disk fills up at the last step',
    () => Object.assign(disk, { failRename: /repaired\.db$/ })
  ],
  ['a newer Orca wrote it', () => writeBytes(60, [0, 0, 0, 99])],
  ['its first page is damaged', () => writeBytes(0, Buffer.alloc(PAGE_SIZE))],
  [
    'the new file misses a row',
    () =>
      Object.assign(disk, {
        at: (step: Step) => {
          if (step === 'after the copy') {
            const work = readdirSync(directory).find((name) => name.startsWith('.journal-')) ?? ''
            const copy = new Database(join(directory, work, 'repaired.db'))
            copy.exec('DELETE FROM journal_events WHERE rowid = 1')
            copy.close()
          }
        }
      })
  ]
])('leaves the damaged database in place when %s', async (_case, arrange) => {
  damagePage('agent_session_records', 'leaf')
  arrange()
  const before = readFileSync(path)
  writeFileSync(journalDamageMarkPath(directory), '')
  await initializeJournalDomainDatabase(directory).catch(() => undefined)
  expect(readFileSync(path).equals(before)).toBe(true)
  expect(existsSync(journalDamageMarkPath(directory))).toBe(true)
  expect(readdirSync(directory).filter((name) => name.startsWith('.journal-domain'))).toEqual([])
})

/** Another program on the file: what SQLite answers when it reads and when it writes. */
function anotherProgram(): string[] {
  const script = `const db = new (require('node:sqlite').DatabaseSync)(process.argv[1], { timeout: 0 })
    const answer = (sql) => { try { db.exec(sql); return 'done' } catch (error) { return error.message } }
    console.log(JSON.stringify([answer('SELECT count(*) FROM agent_session_tabs'),
      answer("INSERT OR IGNORE INTO agent_session_store_meta VALUES('other program', '')")]))`
  return JSON.parse(execFileSync(process.execPath, ['-e', script, path], { encoding: 'utf8' }))
}

itRepairs('lets no other program in between the lock and the swap', async () => {
  damagePage('agent_session_records', 'leaf')
  const answers: [Step, string[]][] = []
  disk.at = (step) => answers.push([step, anotherProgram()])
  const db = await repaired()
  const locked = ['database is locked', 'database is locked']
  expect(answers).toEqual([
    ['after the lock', locked],
    ['after the copy', locked],
    ['before the last check', locked],
    ['before the swap', locked]
  ])
  expect(anotherProgram()).toEqual(['done', 'done'])
  expect(marks(db)).toContain('other program')
  db.close()
})

itRepairs(
  'waits for the next try while another connection uses the file, and keeps its write',
  async () => {
    damagePage('agent_session_records', 'leaf')
    setEnvironmentData(JOURNAL_HOST_START, 'one start')
    writeFileSync(journalDamageMarkPath(directory), '')
    const other = new Database(path)
    other.exec('SELECT count(*) FROM agent_session_tabs')
    await initializeJournalDomainDatabase(directory).catch(() => undefined)
    expect(keptAside()).toEqual([])
    other.exec("INSERT INTO agent_session_store_meta VALUES('written meanwhile', '')")
    other.close()
    await initializeJournalDomainDatabase(directory)
    expect(keptAside()).toHaveLength(1)
    const db = new Database(path)
    expect(marks(db)).toContain('written meanwhile')
    db.close()
  }
)

itRepairs(
  'keeps out a connection that opened the old file and waited, instead of losing its write',
  async () => {
    damagePage('agent_session_records', 'leaf')
    let late: Database.Database | undefined
    disk.at = (step) => {
      late = step === 'before the swap' ? new Database(path) : late
    }
    const db = await repaired()
    expect(() => late?.exec("INSERT INTO agent_session_store_meta VALUES('late', '')")).toThrow(
      'database is locked'
    )
    late?.close()
    db.close()
  }
)

it('tries and logs a repair that cannot work once per start', async () => {
  writeBytes(0, Buffer.alloc(PAGE_SIZE))
  writeFileSync(journalDamageMarkPath(directory), '')
  for (const [start, logged] of [
    ['first start', 1],
    ['first start', 1],
    ['second start', 2]
  ] as const) {
    setEnvironmentData(JOURNAL_HOST_START, start)
    await initializeJournalDomainDatabase(directory)
    expect(repairFailures()).toHaveLength(logged)
  }
})

/** Blanks a page of the chat list and leaves newer rows in the WAL, as a crash does. */
function crashWithUnfoldedRows(): void {
  damagePage('agent_session_records', 'leaf')
  const db = new Database(path)
  db.pragma('wal_autocheckpoint = 0')
  db.exec("INSERT INTO agent_session_store_meta VALUES('only in the WAL', '')")
  const files = ['', '-wal', '-shm'].map(
    (suffix) => [suffix, readFileSync(`${path}${suffix}`)] as const
  )
  db.close()
  files.forEach(([suffix, bytes]) => writeFileSync(`${path}${suffix}`, bytes))
}

const repairFailures = () =>
  vi
    .mocked(console.warn)
    .mock.calls.filter(([text]) => /repairing .* failed/.test(String(text)))
    .map(([, error]) => String(error))

const warnings = () => vi.mocked(console.warn).mock.calls.flat().map(String).join('\n')

const readableRows = (file: string) => {
  const db = new Database(file)
  try {
    return { marks: marks(db), items: ids(db, 'SELECT count(*) FROM journal_items') }
  } finally {
    db.close()
  }
}

async function expectNothingChangesOnWindows(): Promise<void> {
  damagePage('agent_session_records', 'leaf')
  writeFileSync(journalDamageMarkPath(directory), '')
  setEnvironmentData(JOURNAL_HOST_START, 'one start')
  const before = readFileSync(path)
  const names = readdirSync(directory)
  await initializeJournalDomainDatabase(directory)
  await initializeJournalDomainDatabase(directory)
  expect(readFileSync(path).equals(before)).toBe(true)
  expect(readdirSync(directory)).toEqual(names)
  expect(repairFailures()).toEqual([expect.stringMatching(/on Windows.*agent-session-domain\.db/)])
}

it('changes nothing on a pretended Windows and says so once per start', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  await expectNothingChangesOnWindows()
})

it.runIf(process.platform === 'win32')(
  'changes nothing on a real Windows and says so once per start',
  expectNothingChangesOnWindows
)

itRepairs('leaves a database with a second hard link as it is, under both names', async () => {
  damagePage('agent_session_records', 'leaf')
  const other = join(directory, 'other name.db')
  linkSync(path, other)
  const before = readFileSync(path)
  writeFileSync(journalDamageMarkPath(directory), '')
  await initializeJournalDomainDatabase(directory)
  expect(repairFailures()).toEqual([expect.stringContaining('more than one hard link')])
  expect(readFileSync(path).equals(before)).toBe(true)
  expect(readFileSync(other).equals(before)).toBe(true)
  expect(keptAside()).toEqual([])
})

itRepairs(
  'leaves the old file whole under a hard link that is made just before the swap',
  async () => {
    crashWithUnfoldedRows()
    const other = join(directory, 'other name.db')
    let folded = Buffer.alloc(0)
    disk.at = (step) => {
      if (step === 'before the swap') {
        folded = readFileSync(path)
        linkSync(path, other)
      }
    }
    const db = await repaired()
    expect(ids(db, 'SELECT session_id FROM agent_session_records ORDER BY rowid')).toEqual(CHATS)
    expect(marks(db)).toContain('only in the WAL')
    db.close()
    expect(folded.length).toBeGreaterThan(PAGE_SIZE)
    expect(readFileSync(other).equals(folded)).toBe(true)
    expect(warnings()).toContain('another hard link')
  }
)

const move = (backup: string) => renameSync(backup, path)
const copy = (backup: string) => writeFileSync(path, readFileSync(backup))

itRepairs.each([
  ['moved', 'after the lock', move],
  ['moved', 'after the copy', move],
  ['copied', 'after the copy', copy],
  ['moved', 'before the last check', move]
] as const)(
  'never replaces a backup that a person %s into place %s',
  async (_how, when, restore) => {
    const backup = join(directory, 'backup.db')
    const healthy = readFileSync(path)
    writeFileSync(backup, healthy)
    damagePage('agent_session_records', 'leaf')
    const damaged = readFileSync(path)
    writeFileSync(journalDamageMarkPath(directory), '')
    disk.at = (step) => {
      if (step === when) {
        disk.at = () => {}
        restore(backup)
      }
    }
    for (const start of ['first start', 'second start']) {
      setEnvironmentData(JOURNAL_HOST_START, start)
      await initializeJournalDomainDatabase(directory)
      expect(readFileSync(path).equals(healthy)).toBe(true)
      // The person's file took the place of the damaged one, so this copy is the only one left.
      expect(keptAside()).toHaveLength(1)
    }
    expect(readFileSync(join(directory, keptAside()[0])).equals(damaged)).toBe(true)
    // The second start was not held back by that copy: it found the backup healthy.
    expect(existsSync(journalDamageMarkPath(directory))).toBe(false)
  }
)

itRepairs('keeps the WAL of a backup that a person puts in place meanwhile', async () => {
  crashWithUnfoldedRows()
  const parts = ['', '-wal']
  parts.forEach((part) =>
    writeFileSync(join(directory, `backup${part}`), readFileSync(path + part))
  )
  writeFileSync(journalDamageMarkPath(directory), '')
  disk.at = (step) => {
    if (step === 'after the copy') {
      parts.forEach((part) => renameSync(join(directory, `backup${part}`), path + part))
    }
  }
  await initializeJournalDomainDatabase(directory)
  expect(warnings()).toContain('something else replaced or changed')
  expect(readableRows(path).marks).toContain('only in the WAL')
})

itRepairs('puts everything on the disk before it empties the old file', async () => {
  crashWithUnfoldedRows()
  writeFileSync(journalDamageMarkPath(directory), '')
  disk.done = []
  await initializeJournalDomainDatabase(directory)
  const db = 'agent-session-domain.db'
  expect(disk.done.slice(0, disk.done.indexOf(`empty ${db}`) + 1)).toEqual([
    'sync damaged.db',
    'sync damaged.db-wal',
    'sync damaged.db-shm',
    'sync repaired.db',
    `rename damaged.db to ${db}.corrupt-time`,
    `rename damaged.db-wal to ${db}.corrupt-time-wal`,
    `rename damaged.db-shm to ${db}.corrupt-time-shm`,
    `remove ${db}-wal`,
    `remove ${db}-shm`,
    'sync folder',
    `rename repaired.db to ${db}`,
    'sync folder',
    `empty ${db}`
  ])
})

itRepairs('does not swap when the folder cannot be saved before it', async () => {
  crashWithUnfoldedRows()
  writeFileSync(journalDamageMarkPath(directory), '')
  Object.assign(disk, { done: [], failFolderSync: 1 })
  await initializeJournalDomainDatabase(directory).catch(() => undefined)
  expect(disk.done.join()).not.toMatch(/rename repaired|empty/)
  expect(readableRows(path)).toEqual({
    marks: expect.arrayContaining(['only in the WAL']),
    items: [CHATS.length * 6]
  })
  expect(keptAside()).toHaveLength(1)
})

itRepairs(
  'does not empty the old file when the folder cannot be saved after the swap',
  async () => {
    crashWithUnfoldedRows()
    Object.assign(disk, { done: [], failFolderSync: 2 })
    const db = await repaired()
    expect(marks(db)).toContain('only in the WAL')
    db.close()
    expect(disk.done).toContain('rename repaired.db to agent-session-domain.db')
    expect(disk.done.join()).not.toContain('empty')
    expect(warnings()).toContain('was not emptied')
    expect(existsSync(journalDamageMarkPath(directory))).toBe(false)
  }
)

it('only logs a mark that cannot be read, and opens the chats', async () => {
  mkdirSync(journalDamageMarkPath(directory))
  await expect(initializeJournalDomainDatabase(directory)).resolves.toBe(path)
  expect(warnings()).toContain('mark cannot be read')
  expect(readableRows(path).items).toEqual([CHATS.length * 6])
})

itRepairs('still opens the chats when the disk has no room for the mark', async () => {
  damagePage('journal_items', 'leaf')
  writeFileSync(journalDamageMarkPath(directory), '')
  Object.assign(disk, { free: 1024, failMark: true })
  await expect(initializeJournalDomainDatabase(directory)).resolves.toBe(path)
})

itRepairs.each([
  ['the checkpoint says busy', true, 1],
  ['rows are left in the WAL', false, 0]
])('stops before it deletes anything when %s', async (_case, folds, busyResult) => {
  crashWithUnfoldedRows()
  writeFileSync(journalDamageMarkPath(directory), '')
  const prepare = Database.prototype.prepare
  const busy = vi.spyOn(Database.prototype, 'prepare').mockImplementation(function (
    this: Database.Database,
    sql: string
  ) {
    const statement = prepare.call(this, sql)
    const get = () => {
      if (folds) {
        statement.get()
      }
      return { busy: busyResult }
    }
    return /wal_checkpoint/.test(sql) ? Object.assign(Object.create(statement), { get }) : statement
  })
  await initializeJournalDomainDatabase(directory).catch(() => undefined)
  busy.mockRestore()
  expect(repairFailures()).toEqual([expect.stringContaining('WAL could not be folded')])
  expect(keptAside()).toEqual([])
  expect(readableRows(path)).toEqual({
    marks: expect.arrayContaining(['only in the WAL']),
    items: [CHATS.length * 6]
  })
  const db = await repaired()
  expect(marks(db)).toContain('only in the WAL')
  db.close()
})

itRepairs(
  'keeps one copy, and the old file with all its rows, when the last rename fails',
  async () => {
    crashWithUnfoldedRows()
    writeFileSync(journalDamageMarkPath(directory), '')
    disk.failRename = /repaired\.db$/
    for (const start of ['first start', 'second start', 'third start']) {
      setEnvironmentData(JOURNAL_HOST_START, start)
      await initializeJournalDomainDatabase(directory).catch(() => undefined)
      expect(keptAside()).toHaveLength(1)
    }
    disk.failRename = null
    const [kept] = keptAside()
    expect(repairFailures()[2]).toContain(`move ${join(directory, kept)} away`)
    const rows = { marks: expect.arrayContaining(['only in the WAL']), items: [CHATS.length * 6] }
    expect(readableRows(path)).toEqual(rows)
    expect(readableRows(join(directory, kept))).toEqual(rows)

    renameSync(join(directory, kept), join(directory, 'moved away'))
    setEnvironmentData(JOURNAL_HOST_START, 'fourth start')
    await initializeJournalDomainDatabase(directory)
    expect(readableRows(path)).toEqual(rows)
    expect(existsSync(journalDamageMarkPath(directory))).toBe(false)
  }
)
