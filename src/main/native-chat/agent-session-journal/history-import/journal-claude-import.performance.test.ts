// @orca-isolated-worker -- The suite runs the bundled history selection worker.
import { once } from 'node:events'
import { appendFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { expect, it } from 'vitest'
import { JournalSqlDatabase } from '../database/journal-sql-database'
import { SqlAgentSessionJournal } from '../journal-sql-store'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../journal-sql-worker-bundle.test-fixture'
import { decodeAdoptedReplacementItems } from './journal-adopted-source-witness'
import { observeClaudeImport } from './journal-claude-import-projection'
import { createClaudeImportSnapshotReclaimer } from './journal-claude-import-snapshot-reclaim'
import { openClaudeImportSnapshot } from './journal-claude-import-snapshot'
import { prepareClaudeImport } from './journal-claude-import-worker'
import { claudeImportTestEntries } from './journal-claude-import-worker-bundle.test-fixture'
import {
  a,
  decodedItems,
  next,
  row,
  sessionId,
  stopHookFeedback,
  u,
  setupClaudeImportFixture
} from './journal-claude-import.test-fixture'
import type { ClaudeSelectionWorkerData } from './journal-claude-selection-entry'

let database: JournalSqlDatabase | undefined
let openedJournal: SqlAgentSessionJournal | undefined

const fixture = setupClaudeImportFixture(async () => {
  await openedJournal?.close()
  await database?.close()
  openedJournal = undefined
  database = undefined
})
const { prepare } = fixture

it.each([100, 1_000])(
  'reclaims %i canceled append snapshots without restarting',
  async (count) => {
    const { directory, root, source } = fixture
    const content = 'original transcript\n'
    const reclaimer = createClaudeImportSnapshotReclaimer(directory, new AbortController().signal)
    const cancelled = AbortSignal.abort()
    async function capture(path: string) {
      await writeFile(path, content)
      const snapshot = await openClaudeImportSnapshot(path, directory, sessionId)
      await snapshot.copy(() => {})
      return snapshot
    }
    async function retire(snapshot: Awaited<ReturnType<typeof capture>>) {
      expect(await snapshot.close(cancelled)).toBe(false)
      reclaimer.schedule(basename(snapshot.root))
    }

    const active = await capture(source)
    const rewrittenPath = join(root, 'rewritten.jsonl')
    const deletedPath = join(root, 'deleted.jsonl')
    try {
      const rewritten = await capture(rewrittenPath)
      await writeFile(rewrittenPath, 'different transcript content\n')
      await retire(rewritten)
      const deleted = await capture(deletedPath)
      await unlink(deletedPath)
      await retire(deleted)

      for (let i = 0; i < count; i++) {
        const path = join(root, `append-${i}.jsonl`)
        const snapshot = await capture(path)
        await appendFile(path, 'appended row\n')
        await retire(snapshot)
      }
      await reclaimer.whenIdle()

      const kept = [active, rewritten, deleted]
      expect((await fixture.snapshotRoots()).sort()).toEqual(
        kept.map(({ root }) => basename(root)).sort()
      )
      for (const snapshot of kept) {
        expect(await readFile(snapshot.path, 'utf8')).toBe(content)
      }
    } finally {
      await active.close(new AbortController().signal)
    }
  },
  30_000
)

async function openDatabase() {
  database = await JournalSqlDatabase.open(fixture.root, {
    writerPath: journalSqlWorkerPath(),
    readerPath: journalSqlReaderPath(),
    onMaintenanceError: (error) => {
      throw error
    }
  })
  return database
}

it('reclaims after the canceled import child exits through the running SQL writer', async () => {
  const writer = await openDatabase()
  const active = await prepare([u, a])
  const activeRoots = await fixture.snapshotRoots()
  const controller = new AbortController()
  const cancelled = await prepareClaudeImport(
    { directory: fixture.directory, path: fixture.source, sessionId },
    controller.signal,
    claudeImportTestEntries(),
    writer.scheduleSnapshotReclaim
  )
  try {
    expect(await fixture.snapshotRoots()).toHaveLength(2)
    await appendFile(fixture.source, `${JSON.stringify(next)}\n`)
    controller.abort()
  } finally {
    await cancelled.close()
  }
  await expect.poll(() => fixture.snapshotRoots()).toEqual(activeRoots)
  await active.prove()
})

async function openAdoptedJournal() {
  openedJournal = await SqlAgentSessionJournal.open({
    database: await openDatabase(),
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

// Sends a full 16 MiB keep-one item through the child, SDK worker, and file-backed SQLite writer.
it('keeps the full keep-one oversized item and refuses raw-over without leaking snapshots', async () => {
  const blocks = 621_372
  const content = Array.from({ length: blocks - 1 }, () => 'x')
  content.push('xx')
  const keepOne = JSON.stringify({
    type: 'assistant',
    uuid: 'newest',
    parentUuid: null,
    sessionId,
    cwd: '/probe',
    message: { content },
    probePadding: 'p'.repeat(14_291_564)
  })
  expect(Buffer.byteLength(keepOne)).toBe(16_777_215)
  await writeFile(fixture.source, `${keepOne}\n`)
  const prepared = await prepare(undefined, '/probe')
  const items = decodedItems(prepared)
  expect(items).toHaveLength(1)
  expect(Buffer.byteLength(JSON.stringify(items[0]))).toBeGreaterThan(16 * 1024 * 1024)
  const journal = await openAdoptedJournal()
  await journal.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence: 1,
    items: [],
    encodedItems: prepared.encodedItems,
    adoptedHistory: {
      witness: await prepared.prove(),
      cursor: journal.cursor(),
      cancelled: new Int32Array(new SharedArrayBuffer(4))
    }
  })
  await prepared.close()
  expect(await fixture.snapshotRoots()).toEqual([])

  const rawOver = JSON.stringify({
    type: 'assistant',
    uuid: 'newest',
    parentUuid: null,
    sessionId,
    cwd: '/probe',
    message: { content },
    probePadding: 'p'.repeat(14_291_566)
  })
  expect(Buffer.byteLength(rawOver)).toBe(16_777_217)
  await writeFile(fixture.source, `${rawOver}\n`)
  await expect(prepare(undefined, '/probe')).rejects.toThrow(
    'Session transcript record exceeds 16777216 byte limit'
  )
  expect(await fixture.snapshotRoots()).toEqual([])
}, 60_000)

it('reads each parent link once across 1,000 siblings behind 1,000 progress rows', async () => {
  const project = join(fixture.root, 'projects', '-workspace')
  await mkdir(project, { recursive: true })
  const snapshotPath = join(project, `${sessionId}.jsonl`)
  const progress = Array.from({ length: 1_000 }, (_, index) =>
    row(`p-${index}`, index === 0 ? 'feedback' : `p-${index - 1}`, 'progress')
  )
  // A split assistant response shares its message ID across sibling transcript rows.
  const siblings = Array.from({ length: 1_000 }, (_, index) =>
    row(`s-${index}`, 'p-999', 'assistant', {
      message: {
        id: 'siblings',
        role: 'assistant',
        content: [{ type: 'tool_use', id: `tool-${index}`, name: 'Read', input: {} }]
      }
    })
  )
  const rows = [u, a, stopHookFeedback('feedback', 'a', 'Retry.'), ...progress, ...siblings]
  const content = Buffer.from(`${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
  await writeFile(snapshotPath, content)
  const observed = observeClaudeImport(snapshotPath, undefined, new AbortController().signal)
  observed.write(content)
  await observed.end()

  const lookups = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  const workerData: ClaudeSelectionWorkerData & { entry: string; lookups: typeof lookups } = {
    sessionId,
    snapshotPath,
    hostTools: observed.hostTools(),
    ...observed.locationMaps(),
    entry: claudeImportTestEntries().selection,
    lookups
  }
  const worker = new Worker(
    `const { workerData } = require('node:worker_threads')
    const { parentByUuid, lookups, entry } = workerData
    const get = parentByUuid.get.bind(parentByUuid)
    parentByUuid.get = (uuid) => {
      Atomics.add(lookups, 0, 1)
      return get(uuid)
    }
    require(entry)`,
    { eval: true, workerData, env: { ...process.env, CLAUDE_CONFIG_DIR: fixture.root } }
  )
  try {
    const [reply]: unknown[] = await once(worker, 'message')
    expect(reply).toMatchObject({ ok: true })
    expect(Atomics.load(lookups, 0)).toBe(2_003)
    expect(observed.locationMaps().positions.has('p-0')).toBe(false)
  } finally {
    await worker.terminate()
  }
})

it('restores 1,000 trailing preserved meta rows in causal O(N) order without location-lookup sorting', async () => {
  const project = join(fixture.root, 'projects', '-workspace')
  await mkdir(project, { recursive: true })
  const snapshotPath = join(project, `${sessionId}.jsonl`)
  const metaCount = 1_000
  const trailingMeta = Array.from({ length: metaCount }, (_, index) =>
    stopHookFeedback(`m-${index}`, index === 0 ? 'a' : `m-${index - 1}`, `Warning ${index}.`)
  )
  // Duplicate updates in reverse order invert physical lineIndex relative to causal parent->child order.
  const scrambledDuplicates = Array.from({ length: metaCount }, (_, index) => {
    const target = metaCount - 1 - index
    return stopHookFeedback(
      `m-${target}`,
      target === 0 ? 'a' : `m-${target - 1}`,
      `Updated warning ${target}.`
    )
  })
  const rows = [u, a, ...trailingMeta, ...scrambledDuplicates]
  const content = Buffer.from(`${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
  await writeFile(snapshotPath, content)
  const observed = observeClaudeImport(snapshotPath, undefined, new AbortController().signal)
  observed.write(content)
  await observed.end()

  const lookups = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  const workerData: ClaudeSelectionWorkerData & { entry: string; lookups: typeof lookups } = {
    sessionId,
    snapshotPath,
    hostTools: observed.hostTools(),
    ...observed.locationMaps(),
    entry: claudeImportTestEntries().selection,
    lookups
  }
  const worker = new Worker(
    `const { workerData } = require('node:worker_threads')
    const { positions, lookups, entry } = workerData
    const get = positions.get.bind(positions)
    positions.get = (uuid) => {
      Atomics.add(lookups, 0, 1)
      return get(uuid)
    }
    require(entry)`,
    { eval: true, workerData, env: { ...process.env, CLAUDE_CONFIG_DIR: fixture.root } }
  )
  try {
    const [reply]: unknown[] = await once(worker, 'message')
    expect(reply).toMatchObject({ ok: true })
    // 2 selected messages + 1,000 trailing meta rows = 1,002 lookups (no O(K log K) sort).
    expect(Atomics.load(lookups, 0)).toBe(metaCount + 2)
    if (
      typeof reply !== 'object' ||
      reply === null ||
      !('encodedItems' in reply) ||
      !(reply.encodedItems instanceof Uint8Array)
    ) {
      throw new Error('Expected encoded selection items.')
    }
    const items = decodeAdoptedReplacementItems([], reply.encodedItems)
    expect(items.map(({ identity }) => identity.provider === 'claude' && identity.uuid)).toEqual([
      'u',
      'a',
      ...Array.from({ length: metaCount }, (_, index) => `m-${index}`)
    ])
  } finally {
    await worker.terminate()
  }
})
