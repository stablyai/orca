import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  getAppEnvironment,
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
const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
const makePaths = (root: string) => ({
  managedSessionsRoot: join(root, 'managed', 'sessions'),
  systemSessionsRoot: join(root, 'system', 'sessions'),
  markerPath: join(root, 'state', 'backfill-complete.json')
})
const makeSummary = (overrides: Record<string, unknown> = {}) => ({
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
  healOutcome: 'completed',
  ...overrides
})

function createIndexedCodexHome(codexHome: string, indexedThreadIds: readonly string[]): void {
  mkdirSync(join(codexHome, 'sessions'), { recursive: true })
  const db = new SyncDatabase(join(codexHome, 'state_5.sqlite'))
  try {
    db.exec(
      "CREATE TABLE backfill_state (id INTEGER PRIMARY KEY, status TEXT NOT NULL); INSERT INTO backfill_state VALUES (1, 'complete'); CREATE TABLE threads (id TEXT PRIMARY KEY);"
    )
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
  constructor(private readonly onTerminate?: () => Promise<number>) {
    super()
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
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('codex history backfill heavy worker', () => {
  it('runs backfill and heal in a real worker thread, initializes appEnv, preserves internal cache, and certifies marker on main', async () => {
    const root = makeTempDir('orca-backfill-worker-real-')
    const paths = makePaths(root)
    const indexedId = '01950000-0000-7000-8000-000000000001'
    const internalId = '01950000-0000-7000-8000-000000000099'
    const indexedFile = `rollout-2026-12-08T10-00-00-${indexedId}.jsonl`
    writeRollout(paths.managedSessionsRoot, join('2026', '12', '08'), indexedFile, 'cli')
    writeRollout(
      paths.managedSessionsRoot,
      join('2026', '12', '08'),
      `rollout-2026-12-08T10-01-00-${internalId}.jsonl`,
      'internal'
    )
    createIndexedCodexHome(join(root, 'system'), [indexedId])

    const seenInputs: CodexHistoryBackfillWorkerInput[] = []
    const spawnReal = (workerData: CodexHistoryBackfillWorkerInput) => {
      seenInputs.push(workerData)
      return spawnWorkerThread(bundledWorkerPath, {
        name: 'orca-codex-history-backfill',
        workerData
      })
    }
    const deps: CodexHistoryBackfillWorkerClientDeps = {
      resolvePaths: () => paths,
      resolveCodexCommand: async () => '/nonexistent-codex-not-needed',
      spawnWorker: spawnReal
    }

    const result = await runCodexSessionBackfillAndHealInWorker(
      { canWriteCompletionMarker: () => true },
      undefined,
      deps
    )
    expect(result).toMatchObject({
      stopped: false,
      scannedFiles: 2,
      linkedFiles: 2,
      healOutcome: 'completed'
    })
    expect(seenInputs[0].appEnv).toMatchObject({
      isPackaged: false,
      userDataPath: getAppEnvironment().getPath('userData')
    })
    expect(existsSync(join(paths.systemSessionsRoot, '2026', '12', '08', indexedFile))).toBe(true)
    const marker: unknown = JSON.parse(readFileSync(paths.markerPath, 'utf-8'))
    expect(marker).toMatchObject({ coverage: 'full', summary: { linkedFiles: 2 } })

    await runCodexSessionBackfillAndHealInWorker(
      { ignoreCompletionMarker: true, canWriteCompletionMarker: () => true },
      undefined,
      deps
    )
    expect(seenInputs[1].knownInternalThreadIds).toContain(`${join(root, 'system')}\0${internalId}`)
  })

  it('holdCodexRolloutForDeletion stops a running worker and awaits its exit before deleting', async () => {
    const paths = makePaths(makeTempDir('orca-backfill-worker-hold-'))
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
            setTimeout(() => fake.emit('exit', 0), 25)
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
    const paths = makePaths(makeTempDir('orca-backfill-worker-stuck-'))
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

    const started2 = Promise.withResolvers<FakeWorker>()
    const finishHung = Promise.withResolvers<number>()
    const pass2 = runCodexSessionBackfillAndHealInWorker({}, undefined, {
      resolvePaths: () => paths,
      resolveCodexCommand: async () => '/bin/codex',
      stopGraceMs: 25,
      terminateGraceMs: 25,
      spawnWorker: () => {
        const fake = new FakeWorker(() => finishHung.promise)
        started2.resolve(fake)
        return fake
      }
    })
    await started2.promise
    await expect(
      holdCodexRolloutForDeletion(join(paths.managedSessionsRoot, 'b.jsonl'))
    ).rejects.toThrow('did not exit before deletion hold')
    finishHung.resolve(0)
    await pass2
  })

  it('skips paused host with zero idle retries and recovers from worker crash with bounded backoff', async () => {
    const paths = makePaths(makeTempDir('orca-backfill-worker-recover-'))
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
            queueMicrotask(() =>
              spawnCount === 1
                ? fake.emit('exit', 137)
                : fake.emit('message', {
                    type: 'done',
                    ok: true,
                    summary: makeSummary(),
                    markerCommit: null,
                    discoveredInternalThreadIds: []
                  })
            )
            return fake
          }
        })
        if (result && 'linkedFiles' in result && result.linkedFiles === 1) {
          completed.resolve()
        }
        return result
      }
    })

    scheduler.requestRun()
    await Promise.resolve()
    await Promise.resolve()
    expect(spawnCount).toBe(0)
    paused = false
    scheduler.requestRun()
    await completed.promise
    expect(spawnCount).toBe(2)
  })

  it('preserves racing launch full-scan debt when a launch invalidates the marker mid-pass', async () => {
    const root = makeTempDir('orca-backfill-worker-stale-')
    const paths = makePaths(root)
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
            markCodexSessionBackfillMarkerNeedsFullScan(paths.markerPath, true)
            fake.emit('message', {
              type: 'done',
              ok: true,
              summary: makeSummary({ scannedFiles: 5, linkedFiles: 0, skippedExistingFiles: 5 }),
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

    const baseline = readCodexSessionBackfillBaseline(paths.markerPath, paths.systemSessionsRoot)
    expect(baseline?.hasBaseline).toBe(false)
    expect(baseline?.needsScan).toBe(true)
  })

  it('settles legacy audit work in bounded worker mode without changing the audit file', async () => {
    const root = makeTempDir('orca-backfill-worker-legacy-')
    const paths = makePaths(root)
    const threadId = '01950000-0000-7000-8000-000000000042'
    const day = join('2025', '06', '01')
    const name = `rollout-2025-06-01T10-00-00-${threadId}.jsonl`
    writeRollout(paths.systemSessionsRoot, day, name)
    createIndexedCodexHome(join(root, 'system'), [threadId])
    const stateDir = join(root, 'state')
    const auditPath = join(stateDir, 'audit.jsonl')
    const audit = JSON.stringify({
      action: 'hardlink',
      target: join(paths.systemSessionsRoot, day, name)
    })
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(auditPath, audit)
    writeFileSync(
      paths.markerPath,
      JSON.stringify({
        version: 4,
        systemSessionsRoot: paths.systemSessionsRoot,
        coverage: 'full',
        scanFrom: ['2026', '12', '01'],
        baselineScannedFiles: 1
      })
    )

    const result = await runCodexSessionBackfillAndHealInWorker(
      { boundedScan: true, canWriteCompletionMarker: () => true },
      undefined,
      {
        resolvePaths: () => paths,
        resolveCodexCommand: async () => '/nonexistent-codex-not-needed',
        spawnWorker: (workerData) =>
          spawnWorkerThread(bundledWorkerPath, { name: 'orca-codex-history-backfill', workerData })
      }
    )
    expect(result).toBeNull()
    expect(readFileSync(auditPath, 'utf-8')).toBe(audit)
    expect(
      JSON.parse(readFileSync(join(stateDir, 'index-heal-state.json'), 'utf-8'))
    ).toMatchObject({
      legacyAuditBytes: Buffer.byteLength(audit)
    })
  })

  it('posts stop before terminating when the worker inactivity timeout fires', async () => {
    const paths = makePaths(makeTempDir('orca-backfill-worker-inactivity-'))
    let fake!: FakeWorker
    const result = await runCodexSessionBackfillAndHealInWorker({}, undefined, {
      resolvePaths: () => paths,
      resolveCodexCommand: async () => '/bin/codex',
      inactivityTimeoutMs: 20,
      stopGraceMs: 20,
      terminateGraceMs: 20,
      spawnWorker: () => {
        fake = new FakeWorker(async () => 0)
        return fake
      }
    })
    expect(fake.posted).toContainEqual({ type: 'stop' })
    expect(fake.terminated).toBe(true)
    expect(result).toEqual({ deferred: true, reason: 'worker-failed' })
  })
})
