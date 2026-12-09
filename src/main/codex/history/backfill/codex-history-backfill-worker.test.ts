import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  hasAppEnvironment,
  setAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import SyncDatabase from '../../../sqlite/sync-database'
import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import { holdCodexRolloutForDeletion } from '../rollouts/codex-rollout-deletion-guard'
import {
  _internals,
  runCodexSessionBackfillAndHealInWorker,
  type CodexHistoryBackfillWorkerClientDeps
} from './codex-history-backfill-worker-client'
import type { CodexHistoryBackfillWorkerInput } from './codex-history-backfill-worker-protocol'
import {
  markCodexSessionBackfillMarkerNeedsFullScan,
  readCodexSessionBackfillBaseline
} from './codex-session-backfill-marker'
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

function writeRollout(root: string, relDir: string, fileName: string, source = 'cli'): string {
  const dir = join(root, relDir)
  mkdirSync(dir, { recursive: true })
  const filePath = join(dir, fileName)
  writeFileSync(filePath, `${JSON.stringify({ type: 'session_meta', payload: { source } })}\n`)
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
  if (!hasAppEnvironment()) {
    setAppEnvironment({
      isPackaged: () => false,
      getAppPath: () => process.cwd(),
      getVersion: () => '0.0.0',
      getPath: () => tmpdir(),
      onWillQuit: () => () => undefined,
      exit: () => undefined,
      getAppMetrics: () => []
    })
  }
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
  _internals.clearKnownInternalThreadIdsForTests()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('codex history backfill heavy worker', () => {
  it('runs backfill and heal in a real worker thread, initializes appEnv, preserves internal cache, and certifies marker on main', async () => {
    const root = makeTempDir('orca-backfill-worker-real-')
    const managedSessionsRoot = join(root, 'managed', 'sessions')
    const systemHome = join(root, 'system')
    const systemSessionsRoot = join(systemHome, 'sessions')
    const markerPath = join(root, 'state', 'backfill-complete.json')
    const indexedId = '01950000-0000-7000-8000-000000000001'
    const internalId = '01950000-0000-7000-8000-000000000099'
    const indexedFile = `rollout-2026-12-08T10-00-00-${indexedId}.jsonl`
    const internalFile = `rollout-2026-12-08T10-01-00-${internalId}.jsonl`
    writeRollout(managedSessionsRoot, join('2026', '12', '08'), indexedFile, 'cli')
    writeRollout(managedSessionsRoot, join('2026', '12', '08'), internalFile, 'internal')
    createIndexedCodexHome(systemHome, [indexedId])

    const seenInputs: CodexHistoryBackfillWorkerInput[] = []
    const spawnReal = (workerData: CodexHistoryBackfillWorkerInput) => {
      seenInputs.push(workerData)
      return spawnWorkerThread(bundledWorkerPath, {
        name: 'orca-codex-history-backfill',
        workerData
      })
    }

    const result = await runCodexSessionBackfillAndHealInWorker(
      { canWriteCompletionMarker: () => true },
      undefined,
      {
        resolvePaths: () => ({ managedSessionsRoot, systemSessionsRoot, markerPath }),
        resolveCodexCommand: async () => '/nonexistent-codex-not-needed',
        spawnWorker: spawnReal
      }
    )

    expect(result).toMatchObject({
      stopped: false,
      scannedFiles: 2,
      linkedFiles: 2,
      healOutcome: 'completed'
    })
    expect(seenInputs[0].appEnv).not.toBeNull()
    expect(existsSync(join(systemSessionsRoot, '2026', '12', '08', indexedFile))).toBe(true)
    const marker: unknown = JSON.parse(readFileSync(markerPath, 'utf-8'))
    expect(marker).toMatchObject({
      coverage: 'full',
      summary: { linkedFiles: 2 }
    })

    // Second pass receives the home-scoped internal thread key discovered in pass 1.
    await runCodexSessionBackfillAndHealInWorker(
      { ignoreCompletionMarker: true, canWriteCompletionMarker: () => true },
      undefined,
      {
        resolvePaths: () => ({ managedSessionsRoot, systemSessionsRoot, markerPath }),
        resolveCodexCommand: async () => '/nonexistent-codex-not-needed',
        spawnWorker: spawnReal
      }
    )
    expect(seenInputs[1].knownInternalThreadIds).toContain(`${systemHome}\0${internalId}`)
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
          queueMicrotask(() =>
            w.emit('message', {
              type: 'done',
              ok: true,
              summary: null,
              markerCommit: null,
              discoveredInternalThreadIds: []
            })
          )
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

    expect(await passPromise).toEqual({ stopped: true })
  })

  it('terminates a worker that ignores stop, and refuses deletion if terminate itself hangs', async () => {
    const root = makeTempDir('orca-backfill-worker-stuck-')
    const paths = {
      managedSessionsRoot: join(root, 'managed', 'sessions'),
      systemSessionsRoot: join(root, 'system', 'sessions'),
      markerPath: join(root, 'state', 'backfill-complete.json')
    }

    // Case 1: worker ignores stop, terminate() succeeds -> hold unblocks cleanly.
    const started1 = Promise.withResolvers<FakeWorker>()
    const pass1 = runCodexSessionBackfillAndHealInWorker({}, undefined, {
      resolvePaths: () => paths,
      resolveCodexCommand: async () => '/bin/codex',
      stopGraceMs: 30,
      terminateGraceMs: 40,
      spawnWorker: () => {
        const fake = new FakeWorker(async () => 0)
        started1.resolve(fake)
        return fake
      }
    })
    const fake1 = await started1.promise
    const release1 = await holdCodexRolloutForDeletion(join(paths.managedSessionsRoot, 'a.jsonl'))
    release1()
    expect(fake1.terminated).toBe(true)
    expect(await pass1).toEqual({ stopped: true })

    // Case 2: terminate() itself hangs -> hold rejects instead of deleting while worker is live.
    const started2 = Promise.withResolvers<FakeWorker>()
    const finishHungTerminate = Promise.withResolvers<number>()
    const pass2 = runCodexSessionBackfillAndHealInWorker({}, undefined, {
      resolvePaths: () => paths,
      resolveCodexCommand: async () => '/bin/codex',
      stopGraceMs: 25,
      terminateGraceMs: 25,
      spawnWorker: () => {
        const fake = new FakeWorker(() => finishHungTerminate.promise)
        started2.resolve(fake)
        return fake
      }
    })
    await started2.promise
    await expect(
      holdCodexRolloutForDeletion(join(paths.managedSessionsRoot, 'b.jsonl'))
    ).rejects.toThrow('did not exit before deletion hold')
    finishHungTerminate.resolve(0)
    await pass2
  })

  it('skips paused host with zero idle retries and recovers from worker crash with bounded backoff', async () => {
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
      isPaused: () => paused,
      resolveSystemCodexHomePathOverride: () => undefined,
      initialDelayMs: 10,
      deferredRetryDelayMs: 15,
      startBackfill: async (options) => {
        const result = await runCodexSessionBackfillAndHealInWorker(options, undefined, {
          resolvePaths: () => paths,
          resolveCodexCommand: async () => '/bin/codex',
          pauseMessage: () => (paused ? 'Heavy worker host paused' : null),
          spawnWorker: () => {
            spawnCount += 1
            const fake = new FakeWorker()
            if (spawnCount === 1) {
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
                  },
                  markerCommit: null,
                  discoveredInternalThreadIds: []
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

    // While paused, requestRun skips without spawning or arming a retry loop.
    scheduler.requestRun()
    await Promise.resolve()
    await Promise.resolve()
    expect(spawnCount).toBe(0)

    // After unpausing and a new trigger, first spawn crashes (137), backoff retries, second succeeds.
    paused = false
    scheduler.requestRun()
    await completed.promise
    expect(spawnCount).toBe(2)
  })

  it('preserves racing launch full-scan debt when a launch invalidates the marker mid-pass', async () => {
    const root = makeTempDir('orca-backfill-worker-stale-')
    const paths = {
      managedSessionsRoot: join(root, 'managed', 'sessions'),
      systemSessionsRoot: join(root, 'system', 'sessions'),
      markerPath: join(root, 'state', 'backfill-complete.json')
    }
    mkdirSync(join(root, 'state'), { recursive: true })
    writeFileSync(
      paths.markerPath,
      JSON.stringify({
        version: 4,
        systemSessionsRoot: paths.systemSessionsRoot,
        coverage: 'full',
        baselineScannedFiles: 5
      })
    )

    await runCodexSessionBackfillAndHealInWorker(
      { canWriteCompletionMarker: () => true },
      undefined,
      {
        resolvePaths: () => paths,
        resolveCodexCommand: async () => '/bin/codex',
        spawnWorker: () => {
          const fake = new FakeWorker()
          queueMicrotask(() => {
            // Simulate a launch marking full-scan debt while the worker was running.
            markCodexSessionBackfillMarkerNeedsFullScan(paths.markerPath, true)
            fake.emit('message', {
              type: 'done',
              ok: true,
              summary: {
                stopped: false,
                scannedFiles: 5,
                linkedFiles: 0,
                copiedFiles: 0,
                skippedExistingFiles: 5,
                skippedUnexpectedFiles: 0,
                skippedSymlinkFiles: 0,
                skippedUnsupportedFilesystemFiles: 0,
                failedDirectories: 0,
                failedFiles: 0,
                failedHealAuditRecords: 0,
                healOutcome: 'completed'
              },
              markerCommit: {
                coverage: 'full',
                coveredScanDates: [],
                progress: { recentDates: [], truncated: false },
                resumed: false,
                retainPendingScanDates: false
              },
              discoveredInternalThreadIds: []
            })
          })
          return fake
        }
      }
    )

    // The racing launch's needsFullScan debt MUST still be intact!
    const baseline = readCodexSessionBackfillBaseline(paths.markerPath, paths.systemSessionsRoot)
    expect(baseline?.hasBaseline).toBe(false)
    expect(baseline?.needsScan).toBe(true)
  })
})
