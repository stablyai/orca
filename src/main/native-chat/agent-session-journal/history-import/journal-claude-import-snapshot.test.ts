import {
  appendFile,
  mkdir,
  open,
  readdir,
  rename,
  truncate,
  unlink,
  utimes,
  writeFile,
  type FileHandle
} from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { JournalSqlDatabase } from '../database/journal-sql-database'
import { assertAdoptedSourceWitness } from '../journal-domain-adopted-witness'
import { SqlAgentSessionJournal } from '../journal-sql-store'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../journal-sql-worker-bundle.test-fixture'
import {
  admitClaudeImportActive,
  admitClaudeImportInstall,
  admitClaudeImportPreparation
} from './journal-claude-import-admission'
import {
  openClaudeImportSnapshot,
  reclaimClaudeImportSnapshots
} from './journal-claude-import-snapshot'
import {
  a,
  decodedItems,
  next,
  sessionId,
  u,
  setupClaudeImportFixture
} from './journal-claude-import.test-fixture'

let database: JournalSqlDatabase | undefined
let openedJournal: SqlAgentSessionJournal | undefined

const fixture = setupClaudeImportFixture(async () => {
  await openedJournal?.close()
  await database?.close()
  openedJournal = undefined
  database = undefined
})
const { prepare, snapshotRoots } = fixture

async function openAdoptedJournal() {
  database = await JournalSqlDatabase.open(fixture.root, {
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
  expect(await snapshotRoots()).toEqual([])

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
  expect(await snapshotRoots()).toEqual([])
}, 60_000)

it('removes proved snapshot after busy append between prove and close', async () => {
  const prepared = await prepare([u, a])
  const witness = await prepared.prove()
  expect(witness.path).toBe(fixture.source)
  await appendFile(fixture.source, `${JSON.stringify(next)}\n`)
  await prepared.close()
  expect(await snapshotRoots()).toEqual([])
})

it('retains proved snapshot if source is rewritten in place between prove and close', async () => {
  const original = `${[u, a].map((entry) => JSON.stringify(entry)).join('\n')}\n`
  await writeFile(fixture.source, original)
  const prepared = await prepare()
  await prepared.prove()
  await writeFile(fixture.source, original.replace('"text":"a"', '"text":"z"'))
  await prepared.close()
  expect(await snapshotRoots()).toHaveLength(1)
})

it('rejects same-size mtime-restored rewrite and rewrite+append before prove', async () => {
  const original = `${[u, a].map((entry) => JSON.stringify(entry)).join('\n')}\n`
  await writeFile(fixture.source, original)
  const fixedTime = new Date('2026-11-20T10:00:00.000Z')
  await utimes(fixture.source, fixedTime, fixedTime)
  const prepared = await prepare()
  await writeFile(fixture.source, original.replace('"text":"a"', '"text":"b"'))
  await utimes(fixture.source, fixedTime, fixedTime)
  await expect(prepared.prove()).rejects.toMatchObject({ code: 'ERR_ORCA_ADOPTED_SOURCE_CHANGED' })
  await prepared.close()
})

it('validates final pathname witness against replace, unlink, rewrite, and append', async () => {
  const prepared = await prepare([u, a])
  const witness = await prepared.prove()
  assertAdoptedSourceWitness(witness)

  await appendFile(fixture.source, `${JSON.stringify(next)}\n`)
  assertAdoptedSourceWitness(witness)

  const replaced = join(fixture.root, '-workspace', 'replacement.jsonl')
  await writeFile(replaced, `${JSON.stringify(u)}\n`)
  await rename(replaced, fixture.source)
  expect(() => assertAdoptedSourceWitness(witness)).toThrow()

  await unlink(fixture.source)
  expect(() => assertAdoptedSourceWitness(witness)).toThrow()
  await prepared.close()
})

it('reclaims verified crash-left snapshots on startup while preserving sole copies', async () => {
  const { directory, root, source } = fixture
  const content = `${[u, a].map((entry) => JSON.stringify(entry)).join('\n')}\n`
  await writeFile(source, content)
  await mkdir(directory, { recursive: true })

  // 1. Empty crash root -> removed
  const emptyRoot = join(directory, 'import-Empty1')
  await mkdir(join(emptyRoot, 'projects', '-workspace'), { recursive: true })

  // 2. Verified partial crash copy (source still covers its prefix) -> removed
  const verifiedRoot = join(directory, 'import-Verif1')
  const verifiedRel = join('projects', '-workspace', `${sessionId}.jsonl`)
  await mkdir(join(verifiedRoot, 'projects', '-workspace'), { recursive: true })
  await writeFile(join(verifiedRoot, verifiedRel), content.slice(0, 64))
  await writeFile(
    join(verifiedRoot, 'meta.json'),
    JSON.stringify({ version: 1, sourcePath: source, snapshotRelPath: verifiedRel })
  )

  // 3. Sole-copy crash snapshot (source vanished/truncated) -> preserved
  const soleRoot = join(directory, 'import-Sole01')
  const missingSource = join(root, '-workspace', 'deleted.jsonl')
  const soleRel = join('projects', '-workspace', `${sessionId}.jsonl`)
  await mkdir(join(soleRoot, 'projects', '-workspace'), { recursive: true })
  await writeFile(join(soleRoot, soleRel), content)
  await writeFile(
    join(soleRoot, 'meta.json'),
    JSON.stringify({ version: 1, sourcePath: missingSource, snapshotRelPath: soleRel })
  )

  // 4. Unrelated directory -> untouched
  const unrelated = join(directory, 'keep-me')
  await mkdir(unrelated)

  await reclaimClaudeImportSnapshots(
    directory,
    Number.MAX_SAFE_INTEGER,
    new AbortController().signal
  )

  const remaining = (await readdir(directory)).sort()
  expect(remaining).toEqual(['import-Sole01', 'keep-me'])

  // If the original is truncated below snapshot size, preserve it too.
  await writeFile(missingSource, content)
  await truncate(missingSource, 10)
  await reclaimClaudeImportSnapshots(
    directory,
    Number.MAX_SAFE_INTEGER,
    new AbortController().signal
  )
  expect((await readdir(directory)).sort()).toEqual(['import-Sole01', 'keep-me'])
})

it('serializes concurrent preparations, bounds retained imports to two, and aborts queued waiters', async () => {
  const releaseFirst = await admitClaudeImportPreparation()
  const controller = new AbortController()
  const queued = admitClaudeImportPreparation(controller.signal)
  let secondGranted = false
  const second = admitClaudeImportPreparation().then((release) => {
    secondGranted = true
    return release
  })
  controller.abort(new Error('cancelled while queued'))
  await expect(queued).rejects.toThrow('cancelled while queued')
  expect(secondGranted).toBe(false)
  releaseFirst()
  const releaseSecond = await second
  expect(secondGranted).toBe(true)
  releaseSecond()

  const activeOne = await admitClaudeImportActive()
  const activeTwo = await admitClaudeImportActive()
  let thirdAdmitted = false
  const thirdPromise = admitClaudeImportActive().then((release) => {
    thirdAdmitted = true
    return release
  })
  await Promise.resolve()
  expect(thirdAdmitted).toBe(false)
  activeOne()
  const activeThree = await thirdPromise
  expect(thirdAdmitted).toBe(true)
  activeTwo()
  activeThree()
})

it('completes three concurrent imports without deadlocking when one retries on source change', async () => {
  // Reproduces the 3-way cycle: A and B hold active permits, C waits, A releases install before recapture.
  const completed: string[] = []
  const run = async (id: string, failOnce: boolean) => {
    let releaseActive = await admitClaudeImportActive()
    let retry = failOnce
    try {
      while (true) {
        const releaseInstall = await admitClaudeImportInstall()
        let needsRetry = false
        try {
          if (retry) {
            retry = false
            needsRetry = true
          } else {
            completed.push(id)
            return
          }
        } finally {
          releaseInstall()
        }
        if (needsRetry) {
          releaseActive()
          releaseActive = await admitClaudeImportActive()
        }
      }
    } finally {
      releaseActive()
    }
  }
  await Promise.all([run('A', true), run('B', false), run('C', false)])
  expect(completed.sort()).toEqual(['A', 'B', 'C'])
})

it('preserves snapshots when sourcePath is replaced during prefix comparison in reclaim and live close', async () => {
  const { directory, root, source } = fixture
  const content = `${[u, a].map((entry) => JSON.stringify(entry)).join('\n')}\n`
  const replacement = join(root, '-workspace', 'atomic-replacement.jsonl')

  const replaceOnFirstRead = async (run: () => Promise<void>) => {
    const probe = await open(source, 'r')
    const proto = Object.getPrototypeOf(probe) as { read: FileHandle['read'] }
    await probe.close()
    const originalRead = proto.read
    let replaced = false
    const spy = vi.spyOn(proto, 'read').mockImplementation(async function (
      this: FileHandle,
      ...args: Parameters<FileHandle['read']>
    ) {
      if (!replaced) {
        replaced = true
        await rename(replacement, source)
      }
      return await originalRead.apply(this, args)
    })
    try {
      await run()
    } finally {
      spy.mockRestore()
    }
  }

  // 1. Startup reclamation must preserve the snapshot if sourcePath is replaced mid-comparison.
  await writeFile(source, content)
  await writeFile(replacement, `${JSON.stringify(u)}\n`)
  const reclaimRoot = join(directory, 'import-Race01')
  const rel = join('projects', '-workspace', `${sessionId}.jsonl`)
  await mkdir(join(reclaimRoot, 'projects', '-workspace'), { recursive: true })
  await writeFile(join(reclaimRoot, rel), content)
  await writeFile(
    join(reclaimRoot, 'meta.json'),
    JSON.stringify({ version: 1, sourcePath: source, snapshotRelPath: rel })
  )
  await replaceOnFirstRead(() =>
    reclaimClaudeImportSnapshots(directory, Number.MAX_SAFE_INTEGER, new AbortController().signal)
  )
  expect(await readdir(directory)).toEqual(['import-Race01'])

  // 2. Live close (proved + appended -> prefix comparison) must also preserve the snapshot on replace.
  await writeFile(source, content)
  await writeFile(replacement, `${JSON.stringify(u)}\n`)
  const liveDir = join(root, 'live-race-snapshots')
  const snap = await openClaudeImportSnapshot(source, liveDir, sessionId)
  await snap.copy(() => {})
  await snap.prove()
  await appendFile(source, `${JSON.stringify(next)}\n`)
  await replaceOnFirstRead(() => snap.close(new AbortController().signal))
  expect(await readdir(liveDir)).toHaveLength(1)
})
