import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import SyncDatabase from '../../../sqlite/sync-database'
import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import { holdCodexRolloutForDeletion } from '../rollouts/codex-rollout-deletion-guard'
import {
  runCodexSessionBackfillAndHealInWorker,
  type CodexHistoryBackfillWorkerClientDeps
} from './codex-history-backfill-worker-client'
import type { CodexHistoryBackfillWorkerInput } from './codex-history-backfill-worker-entry'
import { markCodexSessionBackfillMarkerPending } from './codex-session-backfill-marker'
import { createCodexSessionMigrationScheduler } from './codex-session-migration-scheduler'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createIndexedCodexHome(codexHome: string, indexedThreadIds: readonly string[]): void {
  mkdirSync(join(codexHome, 'sessions'), { recursive: true })
  const db = new SyncDatabase(join(codexHome, 'state_5.sqlite'))
  try {
    db.exec(`
      CREATE TABLE backfill_state (id INTEGER PRIMARY KEY, status TEXT NOT NULL);
      INSERT INTO backfill_state (id, status) VALUES (1, 'complete');
      CREATE TABLE threads (id TEXT PRIMARY KEY);
    `)
    const insert = db.prepare('INSERT INTO threads (id) VALUES (?)')
    for (const id of indexedThreadIds) {
      insert.run(id)
    }
  } finally {
    db.close()
  }
}

function writeRollout(root: string, relDir: string, fileName: string): string {
  const dir = join(root, relDir)
  mkdirSync(dir, { recursive: true })
  const filePath = join(dir, fileName)
  writeFileSync(
    filePath,
    `${JSON.stringify({ type: 'session_meta', payload: { source: 'cli' } })}\n`
  )
  return filePath
}

class FakeWorker extends EventEmitter implements HostedWorkerThread {
  readonly threadId = 1
  readonly posted: unknown[] = []
  terminated = false
  private readonly onTerminate?: () => Promise<number>

  constructor(onTerminate?: () => Promise<number>) {
    super()
    this.onTerminate = onTerminate
  }

  postMessage(message: unknown): void {
    this.posted.push(message)
  }

  ref(): void {}
  unref(): void {}

  async terminate(): Promise<number> {
    this.terminated = true
    if (this.onTerminate) {
      return this.onTerminate()
    }
    queueMicrotask(() => this.emit('exit', 0))
    return 0
  }
}

let bundledWorkerDir = ''
let bundledWorkerPath = ''

beforeAll(() => {
  bundledWorkerDir = mkdtempSync(join(tmpdir(), 'orca-backfill-worker-bundle-'))
  bundledWorkerPath = join(bundledWorkerDir, 'codex-history-backfill-worker-entry.cjs')
  buildSync({
    entryPoints: [
      fileURLToPath(new URL('./codex-history-backfill-worker-entry.ts', import.meta.url))
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron', 'node:sqlite', 'better-sqlite3', 'bun:sqlite'],
    outfile: bundledWorkerPath
  })
})

afterAll(() => {
  if (bundledWorkerDir) {
    rmSync(bundledWorkerDir, { recursive: true, force: true })
  }
})

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('codex history backfill heavy worker', () => {
  it('runs backfill and heal in a real worker thread and certifies the marker', async () => {
    const root = makeTempDir('orca-backfill-worker-real-')
    const managedSessionsRoot = join(root, 'managed', 'sessions')
    const systemHome = join(root, 'system')
    const systemSessionsRoot = join(systemHome, 'sessions')
    const markerPath = join(root, 'state', 'backfill-complete.json')
    const threadId = '01950000-0000-7000-8000-000000000001'
    const fileName = `rollout-2026-12-08T10-00-00-${threadId}.jsonl`
    writeRollout(managedSessionsRoot, join('2026', '12', '08'), fileName)
    createIndexedCodexHome(systemHome, [threadId])

    const result = await runCodexSessionBackfillAndHealInWorker(
      { canWriteCompletionMarker: () => true },
      undefined,
      {
        resolvePaths: () => ({ managedSessionsRoot, systemSessionsRoot, markerPath }),
        resolveCodexCommand: async () => '/nonexistent-codex-not-needed',
        spawnWorker: (workerData) =>
          spawnWorkerThread(bundledWorkerPath, {
            name: 'orca-codex-history-backfill',
            workerData
          })
      }
    )

    expect(result).toMatchObject({
      stopped: false,
      scannedFiles: 1,
      linkedFiles: 1,
      healOutcome: 'completed'
    })
    expect(existsSync(join(systemSessionsRoot, '2026', '12', '08', fileName))).toBe(true)
    const marker: unknown = JSON.parse(readFileSync(markerPath, 'utf-8'))
    expect(marker).toMatchObject({
      coverage: 'full',
      summary: { linkedFiles: 1 }
    })
  })

  it('holdCodexRolloutForDeletion stops a running worker and awaits its exit before deleting', async () => {
    const root = makeTempDir('orca-backfill-worker-hold-')
    const paths = {
      managedSessionsRoot: join(root, 'managed', 'sessions'),
      systemSessionsRoot: join(root, 'system', 'sessions'),
      markerPath: join(root, 'state', 'backfill-complete.json')
    }
    const rolloutPath = writeRollout(
      paths.managedSessionsRoot,
      join('2026', '12', '08'),
      'rollout-2026-12-08T10-00-00-01950000-0000-7000-8000-000000000002.jsonl'
    )

    const workerStarted = Promise.withResolvers<FakeWorker>()
    let workerExited = false
    const deps: CodexHistoryBackfillWorkerClientDeps = {
      resolvePaths: () => paths,
      resolveCodexCommand: async () => '/bin/codex',
      stopGraceMs: 2_000,
      terminateGraceMs: 2_000,
      spawnWorker: () => {
        const fake = new FakeWorker(async () => {
          workerExited = true
          return 0
        })
        const origPost = fake.postMessage.bind(fake)
        fake.postMessage = (msg: unknown) => {
          origPost(msg)
          if (msg && typeof msg === 'object' && 'type' in msg && msg.type === 'stop') {
            setTimeout(() => {
              fake.emit('done')
              fake.emit('exit', 0)
            }, 25)
          }
        }
        workerStarted.resolve(fake)
        return fake
      }
    }

    const passPromise = runCodexSessionBackfillAndHealInWorker({}, undefined, deps)
    const fake = await workerStarted.promise

    const release = await holdCodexRolloutForDeletion(rolloutPath)
    try {
      expect(workerExited).toBe(true)
      expect(fake.posted).toContainEqual({ type: 'stop' })
      // While the hold is active, a second pass must not spawn a worker.
      let secondSpawned = false
      const blockedPass = runCodexSessionBackfillAndHealInWorker({}, undefined, {
        ...deps,
        spawnWorker: () => {
          secondSpawned = true
          const w = new FakeWorker()
          queueMicrotask(() => w.emit('message', { type: 'done', ok: true, summary: null }))
          return w
        }
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(secondSpawned).toBe(false)
      rmSync(rolloutPath, { force: true })
      release()
      await blockedPass
      expect(secondSpawned).toBe(true)
    } finally {
      release()
    }

    const passResult = await passPromise
    expect(passResult).toEqual({ stopped: true })
  })

  it('unblocks deletion hold via bounded grace timeout if worker ignores stop (missed event)', async () => {
    const root = makeTempDir('orca-backfill-worker-stuck-')
    const paths = {
      managedSessionsRoot: join(root, 'managed', 'sessions'),
      systemSessionsRoot: join(root, 'system', 'sessions'),
      markerPath: join(root, 'state', 'backfill-complete.json')
    }
    const started = Promise.withResolvers<FakeWorker>()
    const passPromise = runCodexSessionBackfillAndHealInWorker({}, undefined, {
      resolvePaths: () => paths,
      resolveCodexCommand: async () => '/bin/codex',
      stopGraceMs: 40,
      terminateGraceMs: 40,
      spawnWorker: () => {
        // Ignores `{ type: 'stop' }` and never emits 'exit' on its own.
        const fake = new FakeWorker(async () => 0)
        started.resolve(fake)
        return fake
      }
    })
    const fake = await started.promise

    const release = await holdCodexRolloutForDeletion(join(paths.managedSessionsRoot, 'a.jsonl'))
    release()

    expect(fake.terminated).toBe(true)
    expect(await passPromise).toEqual({ stopped: true })
  })

  it('recovers after mid-operation worker death and reschedules when the heavy host is paused', async () => {
    const root = makeTempDir('orca-backfill-worker-recover-')
    const paths = {
      managedSessionsRoot: join(root, 'managed', 'sessions'),
      systemSessionsRoot: join(root, 'system', 'sessions'),
      markerPath: join(root, 'state', 'backfill-complete.json')
    }
    let paused = true
    let spawnCount = 0
    const completed = Promise.withResolvers<void>()

    const scheduler = createCodexSessionMigrationScheduler({
      isEligible: () => true,
      isQuitting: () => false,
      resolveSystemCodexHomePathOverride: () => undefined,
      initialDelayMs: 10,
      deferredRetryDelayMs: 25,
      startBackfill: async (options) => {
        const result = await runCodexSessionBackfillAndHealInWorker(options, undefined, {
          resolvePaths: () => paths,
          resolveCodexCommand: async () => '/bin/codex',
          pauseMessage: () => (paused ? 'Heavy worker host paused' : null),
          spawnWorker: () => {
            spawnCount += 1
            const fake = new FakeWorker()
            if (spawnCount === 1) {
              // Simulate crash mid-operation on first real spawn.
              queueMicrotask(() => fake.emit('exit', 137))
            } else {
              queueMicrotask(() =>
                fake.emit('message', {
                  type: 'done',
                  ok: true,
                  summary: {
                    stopped: false,
                    scannedFiles: 1,
                    linkedFiles: 1,
                    copiedFiles: 0,
                    skippedExistingFiles: 0,
                    skippedUnexpectedFiles: 0,
                    skippedSymlinkFiles: 0,
                    skippedUnsupportedFilesystemFiles: 0,
                    failedDirectories: 0,
                    failedFiles: 0,
                    failedHealAuditRecords: 0,
                    healOutcome: 'completed'
                  }
                })
              )
            }
            return fake
          }
        })
        if (result && 'linkedFiles' in result && result.linkedFiles === 1) {
          completed.resolve()
        }
        return result
      }
    })

    // Attempt 1: host is paused -> skips spawn and reschedules.
    scheduler.requestRun()
    await Promise.resolve()
    await Promise.resolve()
    expect(spawnCount).toBe(0)

    // Unpause host: attempt 2 crashes with exit 137 -> reschedules -> attempt 3 succeeds.
    paused = false
    await completed.promise
    expect(spawnCount).toBe(2)
  })

  it('denies stale marker certification when a launch invalidates the marker mid-pass', async () => {
    const root = makeTempDir('orca-backfill-worker-stale-')
    const paths = {
      managedSessionsRoot: join(root, 'managed', 'sessions'),
      systemSessionsRoot: join(root, 'system', 'sessions'),
      markerPath: join(root, 'state', 'backfill-complete.json')
    }
    let replyReceived: unknown = null

    await runCodexSessionBackfillAndHealInWorker(
      { canWriteCompletionMarker: () => true },
      undefined,
      {
        resolvePaths: () => paths,
        resolveCodexCommand: async () => '/bin/codex',
        spawnWorker: (_input: CodexHistoryBackfillWorkerInput) => {
          const fake = new FakeWorker()
          const origPost = fake.postMessage.bind(fake)
          fake.postMessage = (msg: unknown) => {
            origPost(msg)
            replyReceived = msg
            fake.emit('message', { type: 'done', ok: true, summary: null })
          }
          queueMicrotask(() => {
            // Simulate a launch invalidating the marker while the worker was running.
            markCodexSessionBackfillMarkerPending(paths.markerPath, paths.systemSessionsRoot)
            fake.emit('message', { type: 'certify-request' })
          })
          return fake
        }
      }
    )

    expect(replyReceived).toEqual({
      type: 'certify-reply',
      allowed: true,
      generationCurrent: false
    })
  })
})
