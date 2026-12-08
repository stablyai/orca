import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'

const [electronArg, rustArg] = process.argv.slice(2)
if (!electronArg || !rustArg) {
  throw new Error(
    'Usage: node scanner-journal-order-parity.mjs ELECTRON_BINARY RUST_SCANNER_BINARY'
  )
}

const fixture = await mkdtemp(join(tmpdir(), 'orca-journal-order-'))
const dbPath = join(fixture, 'agent-session-domain.db')
const stamp = Date.parse('2026-11-17T06:55:29.729Z')
const rows = [
  ['s01', 'claude'],
  ['s02', 'antigravity'],
  ['s03', 'claude'],
  ['s04', 'antigravity'],
  ['s05', 'opencode2'],
  ['s06', 'codex'],
  ['s07', 'antigravity'],
  ['s08', 'claude'],
  ['s00', 'claude'],
  // A newer Antigravity chat moves every Antigravity journal row ahead on ties.
  ['s09', 'antigravity', 1000]
]

function seedDatabase() {
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE agent_session_records(session_id TEXT, record_json TEXT, adopted_native_id TEXT);
    CREATE TABLE journal_chat_state(session_id TEXT PRIMARY KEY, epoch TEXT, last_sequence INTEGER, last_activity_at INTEGER);
    CREATE TABLE journal_items(session_id TEXT, epoch TEXT, hidden INTEGER, root INTEGER, kind TEXT,
      message_role TEXT, sequence INTEGER, sequence_index INTEGER, ordinal INTEGER, payload_json TEXT, context_clear INTEGER NOT NULL DEFAULT 0);
  `)
  for (const [id, provider, later = 0] of rows) {
    const at = stamp + later
    const message = JSON.stringify({
      itemId: 'journal-message',
      revision: 1,
      observedAt: at,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'tied journal row' }] }
    })
    const record = {
      provider,
      createdAt: stamp,
      updatedAt: at,
      location: { executionHostId: 'local', workspaceId: `repo::${fixture}` }
    }
    db.prepare('INSERT INTO agent_session_records VALUES (?,?,?)').run(
      id,
      JSON.stringify(record),
      null
    )
    db.prepare("INSERT INTO journal_chat_state VALUES (?, 'fixture', 1, ?)").run(id, at)
    db.prepare(
      "INSERT INTO journal_items VALUES (?, 'fixture', 0, 1, 'message', 'user', 1, 0, 0, ?, 0)"
    ).run(id, id === 's00' ? 'not json' : message)
  }
  db.close()
}

async function scanOrder(native) {
  const home = join(fixture, native ? 'rust' : 'node')
  const projects = join(home, 'projects')
  await mkdir(projects, { recursive: true })
  const env = {
    HOME: home,
    USERPROFILE: home,
    XDG_DATA_HOME: join(home, 'data'),
    APPDATA: join(home, 'app-data'),
    LOCALAPPDATA: join(home, 'local-data'),
    ORCA_BACKGROUND_LAUNCH: '1',
    ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
    ...(native ? {} : { ELECTRON_RUN_AS_NODE: '1' })
  }
  const roots = { claudeProjectsDir: projects, wslHomeDirs: [], orcaJournalDbPath: dbPath }
  const stdio = ['ignore', 'ignore', 'inherit', 'ipc']
  const child = native
    ? spawn(resolve(rustArg), [], { env, stdio, windowsHide: true })
    : fork(resolve('out/main/session-scanner-service-entry.js'), [], {
        execPath: resolve(electronArg),
        execArgv: ['--max-old-space-size=384'],
        env,
        stdio,
        windowsHide: true
      })
  const exit = once(child, 'exit')
  void exit.catch(() => {})
  const messages = []
  child.on('message', (message) => {
    messages.push(message)
    if (message.type === 'sessionSearchRoots') {
      child.send({ type: 'sessionSearchRoots', id: message.id, roots })
    }
  })
  const waitFor = async (predicate) => {
    for (let i = 0; i < 1200; i += 1) {
      if (messages.some(predicate)) {
        return
      }
      await delay(50)
    }
    throw new Error('Scanner did not answer in time')
  }
  child.send({ type: 'init', protocol: 2, sessionParseCache: null, sessionSearch: null })
  await waitFor((message) => message.type === 'ready')
  child.send({ type: 'request', id: 2, operation: 'scan', options: roots })
  await waitFor((message) => message.type === 'result' && message.id === 2)
  child.send({ type: 'shutdown' })
  await Promise.race([exit, delay(3000)])
  child.kill()
  const sessions = messages
    .filter((message) => message.type === 'sessions')
    .flatMap((message) => message.sessions ?? [])
    .concat(
      messages
        .filter((message) => message.type === 'result')
        .flatMap((message) => message.value?.result?.sessions ?? [])
    )
  return sessions.map((session) => session.filePath)
}

seedDatabase()
const node = await scanOrder(false)
const rust = await scanOrder(true)
assert.equal(rust.length, rows.length)
assert.deepEqual(
  rust.map((path) => path.split('#orca-journal:')[1]),
  node.map((path) => path.split('#orca-journal:')[1])
)
await rm(fixture, { recursive: true, force: true })
console.log(`journal tie order: ${rows.length} rows match`)
