import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  truncate,
  unlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serialize } from 'node:v8'
import { Worker } from 'node:worker_threads'
import { forkProcess } from '@orca/process-host/fork-process'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { JournalSqlDatabase } from '../database/journal-sql-database'
import { SqlAgentSessionJournal } from '../journal-sql-store'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../journal-sql-worker-bundle.test-fixture'
import Database from '../../../sqlite/sync-database'
import { prepareClaudeAdoption } from '../../agent-session-wire/acquisition/structured-agent-session-claude-adoption'
import { journalDomainDatabasePath } from '../database/journal-host-database'
import { claudeImportSnapshotDirectory } from './journal-claude-import-snapshot'
import * as importWorker from './journal-claude-import-worker'
import type { PreparedClaudeImport } from './journal-claude-import-worker'
import { claudeImportTestEntries } from './journal-claude-import-worker-bundle.test-fixture'
import type { ClaudeSelectionReply } from './journal-claude-selection-entry'

const { prepareClaudeImport } = importWorker
const sessionId = '036bbe91-0be6-4ad5-b63d-b247ec7298ae'
const timestamp = '2026-11-20T10:00:01.000Z'
const cwd = '/workspace'
let root: string
let source: string
let directory: string
let workers: PreparedClaudeImport[]
let database: JournalSqlDatabase | undefined
let openedJournal: SqlAgentSessionJournal | undefined

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-claude-history-'))
  const project = join(root, '-workspace')
  await mkdir(project)
  source = join(project, `${sessionId}.jsonl`)
  directory = claudeImportSnapshotDirectory(root)
  workers = []
})
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(workers.map((worker) => worker.close()))
  await openedJournal?.close()
  await database?.close()
  openedJournal = undefined
  database = undefined
  await rm(root, { recursive: true, force: true })
})

function row(
  uuid: string | number | undefined,
  parentUuid: string | null,
  type = 'user',
  fields: Record<string, unknown> = {}
) {
  return {
    uuid,
    parentUuid,
    type,
    sessionId,
    cwd,
    timestamp,
    message: {
      id: uuid,
      role: type,
      content: [{ type: 'text', text: uuid === '' ? 'uuid-less turn' : String(uuid) }]
    },
    ...fields
  }
}
const u = row('u', null)
const a = row('a', 'u', 'assistant')
const next = row('next', 'a')
const hidden = row('hidden', null, 'user', { isSidechain: true })
const queue = row('queue', 'a', 'attachment', {
  attachment: { type: 'queued_command', prompt: 'queued', commandMode: 'prompt' }
})
const compact = {
  type: 'system',
  subtype: 'compact_boundary',
  uuid: 'boundary',
  parentUuid: 'a',
  sessionId,
  cwd,
  timestamp,
  compactMetadata: { trigger: 'auto', preTokens: 50 }
}
const summary = row('summary', 'boundary', 'user', { isCompactSummary: true, isMeta: true })
const recap = row('recap', 'a', 'system', {
  subtype: 'local_command',
  commandRun: { command: 'recap' },
  content: '<local-command-stdout>recapped history</local-command-stdout>'
})
const tool = row('edit', 'u', 'assistant', {
  message: {
    id: 'shared',
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'tool', name: 'Edit', input: {} }]
  }
})
const result = row('result', 'edit', 'user', {
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'result' }]
  },
  toolUseResult: {
    structuredPatch: [
      { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+new'] }
    ]
  }
})

async function prepare(
  rows?: readonly unknown[],
  options: { signal?: AbortSignal; selection?: string; precompactFlag?: string } = {}
) {
  if (rows) {
    await writeFile(source, `${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
  }
  const prepared = await prepareClaudeImport(
    {
      directory,
      path: source,
      sessionId,
      precompactFlag: options.precompactFlag,
      source: { workspaceCwd: cwd, providerSessionId: sessionId }
    },
    options.signal,
    claudeImportTestEntries(options.selection)
  )
  workers.push(prepared)
  return prepared
}

function ids(prepared: PreparedClaudeImport) {
  return prepared.items.map(({ identity }) =>
    identity.provider === 'claude'
      ? identity.uuid
      : identity.provider === 'legacy'
        ? identity.recordId
        : ''
  )
}

async function openAdoptedJournal() {
  database = await JournalSqlDatabase.open(root, {
    writerPath: journalSqlWorkerPath(),
    readerPath: journalSqlReaderPath(),
    onMaintenanceError: (error) => {
      throw error
    }
  })
  openedJournal = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId: 'adopted',
      workspaceId: 'workspace',
      hostId: 'local',
      agent: 'claude',
      providerHandle: { agent: 'claude', transport: 'claude-sdk', nativeId: sessionId }
    }
  })
  return openedJournal
}

it.each([
  {
    name: 'hidden anchor',
    rows: [u, row('hidden', 'u', 'assistant', { isSidechain: true }), row('tip', 'hidden')],
    selected: ['u', 'tip']
  },
  { name: 'original branch', rows: [u, hidden], selected: ['u'] },
  { name: 'new branch', rows: [u, row('branch', null)], selected: ['branch'] },
  {
    name: 'quiet turn',
    rows: [
      u,
      row('quiet', 'u', 'assistant', {
        closesQuietTurn: true,
        message: { role: 'assistant', content: [{ type: 'text', text: 'No response requested.' }] }
      })
    ],
    selected: ['u']
  },
  {
    name: 'built-in fallback',
    rows: [row('u', 's'), row('s', 'u', 'system'), row('p', 'u', 'progress')],
    selected: ['u']
  },
  {
    name: 'duplicate',
    rows: [u, a, { ...a, timestamp: '2026-11-20T10:00:02.000Z' }, next],
    selected: ['u', 'a', 'next']
  },
  {
    name: 'F1',
    rows: [u, a, row(undefined, 'a'), row(undefined, null, 'assistant'), next],
    selected: ['u', 'a', 'next']
  },
  {
    name: 'F2',
    rows: [u, a, row('', 'a'), row('', null, 'assistant'), next],
    selected: ['u', 'a', 'next']
  },
  { name: 'empty UUID leaf', rows: [u, a, row('', 'a')], selected: ['u', 'a', '#2'] },
  { name: 'non-string UUID', rows: [u, a, row(3, 'a')], selected: ['u', 'a'] },
  {
    name: 'parent of empty UUID',
    rows: [u, row('', 'u'), row('orphan', '')],
    selected: ['orphan']
  },
  {
    name: 'parent of missing UUID',
    rows: [u, row(undefined, 'u'), row('orphan', 'missing')],
    selected: ['orphan']
  },
  {
    name: 'queued attachment without UUID',
    rows: [u, a, { ...queue, uuid: undefined }],
    selected: ['u', 'a']
  },
  {
    name: 'tool records without UUIDs',
    rows: [u, a, { ...tool, uuid: undefined }, { ...result, uuid: undefined }, next],
    selected: ['u', 'a', 'next']
  },
  {
    name: 'compaction rows without UUIDs',
    rows: [u, a, { ...compact, uuid: undefined }, { ...summary, uuid: undefined }, next],
    selected: ['u', 'a', 'next']
  },
  {
    name: 'local command without UUID',
    rows: [
      u,
      a,
      row(undefined, 'a', 'user', {
        message: { role: 'user', content: '<command-name>/cost</command-name>' }
      })
    ],
    selected: ['u', 'a']
  },
  {
    name: 'recap row without UUID',
    rows: [u, a, { ...recap, uuid: undefined }],
    selected: ['u', 'a']
  },
  { name: 'trailing queue', rows: [u, a, queue], selected: ['u', 'a', 'queue'] },
  {
    name: 'trailing recap',
    rows: [u, a, recap],
    selected: ['u', 'a']
  },
  {
    name: 'recap on the selected chain',
    rows: [u, a, recap, row('after', 'recap')],
    selected: ['u', 'a', 'recap', 'after']
  },
  {
    name: 'compaction',
    rows: [u, a, compact, summary, row('after', 'summary')],
    selected: ['u', 'a', 'after']
  },
  {
    name: 'precompact cutoff',
    rows: [
      u,
      a,
      { type: 'padding', data: 'x'.repeat(5_242_880) },
      compact,
      summary,
      row('after', 'summary')
    ],
    selected: ['after']
  },
  {
    name: 'tool forks',
    rows: [
      u,
      tool,
      row('parallel', 'u', 'assistant', { message: { ...a.message, id: 'shared' } }),
      result,
      row('after', 'result')
    ],
    selected: ['u', 'edit', 'parallel', 'result', 'after']
  }
])(
  'projects the selected history for $name',
  async ({ rows, selected, name }) => {
    const prepared = await prepare(rows)
    expect(ids(prepared)).toEqual(selected)
    if (name === 'duplicate') {
      expect(prepared.items[1]?.observedAt).toBe(1795168802000)
    } else if (name === 'trailing queue') {
      expect(prepared.items.at(-1)?.body).toMatchObject({
        blocks: [{ type: 'text', text: 'queued' }]
      })
    } else if (name === 'tool forks') {
      expect(prepared.items.at(-2)?.body).toMatchObject({
        blocks: [{ type: 'tool-result', editPatch: { hunks: [{ lines: ['-old', '+new'] }] } }]
      })
    }
  },
  30_000
)

it('keeps the normalized voice turn at the end of an unterminated transcript', async () => {
  const voice = row('voice', 'a', 'system', {
    subtype: 'voice_call_talk',
    content: 'spoken prompt',
    origin: { kind: 'voice-call' }
  })
  await writeFile(source, [u, a, voice].map((entry) => JSON.stringify(entry)).join('\n'))
  const prepared = await prepare()
  expect(ids(prepared)).toEqual(['u', 'a', 'voice'])
  expect(prepared.items.at(-1)?.body).toMatchObject({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'spoken prompt' }]
  })
})

it('uses selected host tool blocks from the last snapshot record', async () => {
  const invocation = row('a', 'u', 'assistant', {
    hostHiddenToolUseIds: ['parent-tool'],
    message: {
      ...a.message,
      content: [
        ...a.message.content,
        { type: 'tool_use', id: 'parent-tool', name: 'Agent', input: {} }
      ]
    }
  })
  const host = {
    type: 'host-row',
    rowUuid: 'host',
    ranByToolUseId: 'parent-tool',
    timestamp,
    block: { type: 'tool_use', id: 'child-tool', name: 'Read', input: {} }
  }
  await writeFile(source, [u, invocation, host].map((entry) => JSON.stringify(entry)).join('\n'))
  const prepared = await prepare()
  expect(ids(prepared)).toEqual(['u', 'a', 'host'])
  expect(prepared.items[1]?.body).toMatchObject({ blocks: [{ type: 'text', text: 'a' }] })
  expect(prepared.items[2]?.body).toMatchObject({
    kind: 'tool-call',
    callId: 'child-tool',
    name: 'Read'
  })
})

// This fixture streams more than 16 MiB of normalized bodies through the isolated reader and import worker.
it('sends only identities and retained bodies across IPC for a large normalized selection', async () => {
  const project = join(root, 'projects', '-workspace')
  const snapshotPath = join(project, `${sessionId}.jsonl`)
  await mkdir(project, { recursive: true })
  const blocks = Array.from({ length: 128 }, () => ({ type: 'text', text: 'x'.repeat(8192) }))
  const uuids = Array.from({ length: 36 }, (_, index) => `tool-${index}`)
  const rows = uuids.map((uuid, index) =>
    row(uuid, uuids[index - 1] ?? null, 'assistant', {
      hostHiddenToolUseIds: [uuid],
      message: {
        id: uuid,
        role: 'assistant',
        content: [...blocks, { type: 'tool_use', id: uuid, name: 'Agent', input: {} }]
      }
    })
  )
  const transcript = rows.map((entry) => JSON.stringify(entry)).join('\n')
  expect(Buffer.byteLength(transcript)).toBeGreaterThan(36 * 1024 * 1024)
  await writeFile(snapshotPath, transcript)
  const child = forkProcess({
    modulePath: claudeImportTestEntries().selection,
    execPath: process.execPath,
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    serialization: 'advanced',
    env: { ...process.env, CLAUDE_CONFIG_DIR: root, CLAUDE_CODE_DISABLE_PRECOMPACT_SKIP: '1' }
  })
  const closed = once(child, 'close')
  let transferred = 0
  let projected: Extract<ClaudeSelectionReply, { kind: 'projected' }> | undefined
  child.on('message', (reply: ClaudeSelectionReply) => {
    transferred += serialize(reply).byteLength
    if (reply.kind === 'selected') {
      child.send(reply.messages.map(({ uuid }) => uuids.indexOf(uuid)))
    } else if (reply.kind === 'projected') {
      projected = reply
    }
  })
  child.send({ sessionId, snapshotPath, hostTools: uuids })
  expect(await closed).toEqual([0, null])
  expect(transferred).toBeLessThanOrEqual(16 * 1024 * 1024)
  const expected = uuids.slice(21).map((uuid) => ({
    identity: { provider: 'claude', sessionId, uuid },
    body: { kind: 'message', role: 'assistant', blocks },
    observedAt: Date.parse(timestamp),
    ownerFence: 0
  }))
  const digest = (value: unknown) =>
    createHash('sha256').update(JSON.stringify(value)).digest('hex')
  expect(projected?.items).toHaveLength(15)
  expect(digest(projected?.items)).toBe(digest(expected))
}, 30_000)

it('keeps a validated compaction notice when selected rows have no displayable message', async () => {
  const prepared = await prepare([
    { ...compact, parentUuid: null },
    { ...summary, isMeta: false }
  ])
  expect(ids(prepared)).toEqual(['boundary'])
  expect(prepared.items[0]?.body).toEqual({
    kind: 'status',
    text: 'Context compacted',
    presentation: 'compaction'
  })
})

it('uses the provider precompact flag in the isolated SDK process', async () => {
  const prepared = await prepare(
    [
      u,
      a,
      { type: 'padding', data: 'x'.repeat(5_242_880) },
      compact,
      summary,
      row('after', 'summary')
    ],
    { precompactFlag: '1' }
  )
  expect(ids(prepared)).toEqual(['u', 'a', 'after'])
})

it('returns unavailable for the selected empty chain and for an isolated loader failure', async () => {
  await expect(prepare([u, hidden, row('terminal', 'hidden', 'system')])).rejects.toThrow(
    'could not be read'
  )
  await expect(prepare([u], { selection: 'missing.js' })).rejects.toThrow('could not be read')
  expect(await readdir(directory)).toHaveLength(2)
  expect(await readFile(source, 'utf8')).toBe(`${JSON.stringify(u)}\n`)
})

it.each(['empty recapture', 'reader exit', 'loader failure'] as const)(
  'refuses unreadable Claude adoption without writing history: %s',
  async (failure) => {
    await writeFile(source, `${JSON.stringify(u)}\n`)
    const adoption = {
      providerHandle: { agent: 'claude', transport: 'claude-sdk', nativeId: sessionId } as const,
      transcriptPath: source
    }
    const entries = claudeImportTestEntries(failure === 'loader failure' ? 'missing.js' : undefined)
    if (failure === 'reader exit') {
      const worker = join(root, 'faulted-reader.cjs')
      await writeFile(
        worker,
        `const { parentPort } = require('node:worker_threads')
parentPort.once('message', (message) => {
  if (message === 'prove') process.exit(1)
})
require(${JSON.stringify(entries.worker)})`
      )
      entries.worker = worker
    }
    vi.spyOn(importWorker, 'prepareClaudeImport').mockImplementation((input, signal) =>
      prepareClaudeImport(input, signal, entries)
    )
    const refusal = {
      refusal: {
        code: 'agent_session_identity_required',
        details: { reason: 'transcriptUnreadable' }
      }
    }
    const journal = await openAdoptedJournal()
    const cursor = journal.cursor()
    const prepared = prepareClaudeAdoption(adoption, { stateDirectory: root })
    if (failure === 'loader failure') {
      await expect(prepared).rejects.toMatchObject(refusal)
    } else {
      const importHistory = await prepared
      try {
        if (failure === 'empty recapture') {
          await writeFile(source, `${JSON.stringify(hidden)}\n`)
        }
        await expect(
          importHistory.apply(journal, async (items, adoptedHistory) =>
            journal.write({
              kind: 'epoch-replace',
              reason: 'legacy_import',
              fence: 1,
              items,
              adoptedHistory
            })
          )
        ).rejects.toMatchObject(refusal)
      } finally {
        await importHistory.close()
      }
    }
    expect(journal.cursor()).toEqual(cursor)
  },
  30_000
)

it.each([false, true])(
  're-hashes the same handle after a timestamp-restored rewrite (append=%s)',
  async (append) => {
    const saved = `${[u, hidden].map((entry) => JSON.stringify(entry)).join('\n')}\n`
    const stamp = new Date('2026-11-20T10:00:01.000Z')
    await writeFile(source, saved)
    await utimes(source, stamp, stamp)
    const prepared = await prepare()
    expect(ids(prepared)).toEqual(['u'])
    const destination = await openAdoptedJournal()
    await destination.write({
      kind: 'epoch-replace',
      reason: 'legacy_import',
      fence: 1,
      items: prepared.items
    })
    const before = await destination.history({ direction: 'tail', limit: 20 })
    await writeFile(source, saved.replace('"text":"hidden"', '"text":"edited"'))
    await utimes(source, stamp, stamp)
    if (append) {
      await appendFile(source, `${JSON.stringify(a)}\n`)
    }
    await expect(prepared.prove()).rejects.toMatchObject({
      code: 'ERR_ORCA_ADOPTED_SOURCE_CHANGED'
    })
    const after = await destination.history({ direction: 'tail', limit: 20 })
    expect(after.result.page.items).toEqual(before.result.page.items)
    await prepared.close()
    expect(await readdir(directory)).toHaveLength(1)
  }
)

it('removes redundant copies on settlement and preserves unproved crash leftovers', async () => {
  const complete = await prepare([u])
  await complete.prove()
  await complete.close()
  expect(await readdir(directory)).toEqual([])

  const controller = new AbortController()
  const cancelled = await prepare([u], { signal: controller.signal })
  controller.abort()
  await expect(cancelled.prove()).rejects.toMatchObject({ name: 'AbortError' })
  await cancelled.close()
  const [cancelledRoot] = await readdir(directory)
  expect(cancelledRoot).toBeDefined()
  expect(
    await readFile(
      join(directory, cancelledRoot!, 'projects', '-workspace', `${sessionId}.jsonl`),
      'utf8'
    )
  ).toBe(`${JSON.stringify(u)}\n`)

  const partial = join(directory, 'import-ABCDEF', 'projects', '-workspace', `${sessionId}.jsonl`)
  await mkdir(join(directory, 'import-ABCDEF', 'projects', '-workspace'), { recursive: true })
  await writeFile(partial, '{"type":"user"')
  await mkdir(join(directory, 'import-EMPTY0', 'projects', '-workspace'), { recursive: true })
  await mkdir(join(root, 'import-OUTSID'))
  const completeCrash = join(directory, 'import-CRASH0', 'projects', '-workspace')
  await mkdir(completeCrash, { recursive: true })
  await writeFile(join(completeCrash, `${sessionId}.jsonl`), `${JSON.stringify(u)}\n`)
  database = await JournalSqlDatabase.open(root, {
    writerPath: journalSqlWorkerPath(),
    readerPath: journalSqlReaderPath(),
    onMaintenanceError: (error) => {
      throw error
    }
  })
  await vi.waitFor(async () => {
    expect((await readdir(directory)).sort()).toEqual(
      ['import-ABCDEF', 'import-CRASH0', cancelledRoot].sort()
    )
  })
  expect(await readFile(partial, 'utf8')).toBe('{"type":"user"')
  expect(await readdir(root)).toContain('import-OUTSID')
})

// This test starts the real journal writer worker and SQLite while a snapshot sweep is held open.
it('opens the writer during a blocked snapshot sweep and stops the sweep on close', async () => {
  const empty = join(directory, 'import-EMPTY0')
  await mkdir(empty, { recursive: true })
  const entry = join(root, 'paused-snapshot-cleanup.cjs')
  await writeFile(
    entry,
    `const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs/promises')
for (const method of ['opendir', 'readdir']) {
  const original = fs[method]
  fs[method] = async (path, ...args) => {
    if (path === workerData.snapshotDirectory) {
      parentPort.postMessage({ type: 'cleanup-started' })
      await new Promise((resolve) => parentPort.once('message', resolve))
    }
    return original(path, ...args)
  }
}
require(${JSON.stringify(journalSqlWorkerPath())})`
  )
  const writer = new Worker(entry, {
    workerData: {
      filename: journalDomainDatabasePath(root),
      stateDirectory: root,
      snapshotDirectory: directory
    }
  })
  try {
    const replies: string[] = []
    const cleanupStarted = Promise.withResolvers<void>()
    writer.on('message', ({ type }: { type: string }) => {
      replies.push(type)
      if (type === 'cleanup-started') {
        cleanupStarted.resolve()
      }
    })
    await cleanupStarted.promise
    expect(replies).toEqual(['ready', 'cleanup-started'])
    const exited = once(writer, 'exit')
    writer.postMessage({ id: 1, command: { type: 'close' } })
    expect(await exited).toEqual([0])
    expect(replies).toEqual(['ready', 'cleanup-started', 'done'])
    expect(await readdir(directory)).toEqual(['import-EMPTY0'])
  } finally {
    await writer.terminate()
  }
}, 30_000)

// This fixture sends the full 16 MiB payload through both workers and SQLite.
it('keeps the full oversized newest item and still refuses an oversized raw record', async () => {
  const journal = await openAdoptedJournal()
  const blocks = 621_372
  const content = Array.from({ length: blocks - 1 }, () => 'x')
  content.push('xx')
  const raw = JSON.stringify({
    type: 'assistant',
    uuid: 'newest',
    parentUuid: null,
    sessionId,
    cwd: '/probe',
    message: { content },
    probePadding: 'p'.repeat(14_291_564)
  })
  expect(Buffer.byteLength(raw)).toBe(16_777_215)
  await writeFile(source, `${raw}\n`)
  const prepared = await prepareClaudeImport(
    {
      directory,
      path: source,
      sessionId,
      source: { workspaceCwd: '/probe', providerSessionId: sessionId }
    },
    undefined,
    claudeImportTestEntries()
  )
  workers.push(prepared)
  expect(prepared.items).toHaveLength(1)
  expect(Buffer.byteLength(JSON.stringify(prepared.items[0]))).toBe(16_777_217)
  await journal.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence: 1,
    items: prepared.items,
    adoptedHistory: {
      witness: await prepared.prove(),
      cursor: journal.cursor(),
      cancelled: new Int32Array(new SharedArrayBuffer(4))
    }
  })
  const stored = new Database(journalDomainDatabasePath(root), { readonly: true })
  try {
    const payload = JSON.parse(
      String(
        stored.prepare('SELECT payload_json FROM journal_items WHERE session_id=?').get('adopted')
          ?.payload_json
      )
    )
    expect(payload.body.blocks).toHaveLength(blocks)
    expect(payload.body.blocks.at(-1)).toEqual({ type: 'text', text: 'xx' })
  } finally {
    stored.close()
  }
  const frame = await journal.history({ direction: 'tail', limit: 20 })
  expect(frame.result.page.items[0]?.body).toMatchObject({
    kind: 'status',
    presentation: 'history-item-too-large',
    text: 'This part of the chat was too large to show.'
  })
  await writeFile(source, `${raw.slice(0, -2)}pp"}\n`)
  await expect(prepare()).rejects.toThrow('Session transcript record exceeds 16777216 byte limit')
}, 120_000)

it.each([
  'replace',
  'unlink',
  'rewrite',
  'append before proof',
  'append',
  'truncate after growth',
  'rewrite after growth',
  'append after growth'
] as const)(
  'checks the proved pathname inside the writer: %s',
  async (mutation) => {
    const journal = await openAdoptedJournal()
    const bytes = `${JSON.stringify(u).padEnd(999)}\n`
    await writeFile(source, bytes)
    const prepared = await prepare()
    if (mutation.endsWith('after growth')) {
      await appendFile(source, ' '.repeat(500))
    } else if (mutation === 'append before proof') {
      await appendFile(source, `${JSON.stringify(a)}\n`)
    }
    const witness = await prepared.prove()
    const cursor = journal.cursor()
    if (mutation === 'replace') {
      await rename(source, `${source}.previous`)
      await writeFile(source, bytes)
    } else if (mutation === 'unlink') {
      await unlink(source)
    } else if (mutation === 'rewrite') {
      await writeFile(source, bytes.replace('"text":"u"', '"text":"z"'))
      await utimes(source, new Date('2026-11-20'), new Date('2026-11-20'))
    } else if (mutation === 'append') {
      await appendFile(source, `${JSON.stringify(a)}\n`)
    } else if (mutation === 'truncate after growth') {
      await truncate(source, 1200)
    } else if (mutation === 'rewrite after growth') {
      const writer = await open(source, 'r+')
      try {
        await writer.write(bytes.replace('"text":"u"', '"text":"z"'))
        await writer.utimes(new Date('2026-11-20'), new Date('2026-11-20'))
      } finally {
        await writer.close()
      }
    } else if (mutation === 'append after growth') {
      await appendFile(source, '\n')
    }
    const write = journal.write({
      kind: 'epoch-replace',
      reason: 'legacy_import',
      fence: 1,
      items: prepared.items,
      adoptedHistory: { witness, cursor, cancelled: new Int32Array(new SharedArrayBuffer(4)) }
    })
    if (
      mutation === 'append' ||
      mutation === 'append before proof' ||
      mutation === 'append after growth'
    ) {
      await write
      const frame = await journal.history({ direction: 'tail', limit: 20 })
      expect(frame.result.page.items.map(({ itemId }) => itemId)).toEqual([`claude:${sessionId}:u`])
    } else {
      await expect(write).rejects.toMatchObject({ code: 'ERR_ORCA_ADOPTED_SOURCE_CHANGED' })
      expect(journal.cursor()).toEqual(cursor)
    }
  },
  30_000
)
