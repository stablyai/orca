import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../../sqlite/sync-database'
import { ForeignSqliteReaderClient } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-client'
import { handleForeignSqliteReaderRequest } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-dispatch'
import type { ForeignSqliteReaderRequest } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-protocol'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import { runCodexSessionBackfillAndHealPass } from '../backfill/codex-session-backfill'
import { markCodexSessionBackfillMarkerPending } from '../backfill/codex-session-backfill-marker'
import { healCodexIndexPendingRollouts } from '../shared-store/codex-account-history-index'
import { _internals as wslHistoryInternals } from '../shared-store/wsl-codex-account-history'
import { _internals as accountHealInternals } from './codex-account-session-index-heal'
import {
  runCodexSessionIndexHeal,
  type CodexSessionIndexHealOptions
} from './codex-session-index-heal'
import {
  HEAL_FAILED_STATE_MAX_ENTRIES,
  HEAL_FAILED_THREAD_RETRY_INTERVAL_MS,
  capFailedHealEntries
} from './codex-session-index-heal-retry-state'
import type {
  CodexSessionIndexHealPaths,
  PendingHealThread
} from './codex-session-index-heal-state'
import {
  filterPendingCodexHealThreads,
  prepareDueHealCandidates
} from './codex-session-index-heal-filter'
import { readCodexStateDbIndexedThreads } from './codex-state-db'
import {
  _internals as offMainInternals,
  readCodexStateDbIndexedThreadsOffMain
} from './codex-state-db-off-main'

const roots: string[] = []
let client: ForeignSqliteReaderClient | null = null

afterEach(() => {
  client?.dispose()
  client = null
  offMainInternals.resetForTests()
  accountHealInternals.resetFailedThreads()
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

function makeThreadId(index: number): string {
  return `0199a1b2-c3d4-7e5f-8a9b-${index.toString(16).padStart(12, '0')}`
}

function writeRollout(filePath: string, threadId: string, source: unknown): void {
  mkdirSync(join(filePath, '..'), { recursive: true })
  const line = JSON.stringify({
    timestamp: '2026-01-01T10:00:00.000Z',
    type: 'session_meta',
    payload: {
      id: threadId,
      timestamp: '2026-01-01T10:00:00.000Z',
      cwd: '/tmp/work',
      originator: 'codex_cli_rs',
      cli_version: '0.174.0',
      source
    }
  })
  writeFileSync(filePath, `${line}\n`)
}

function writeStateDb(
  codexHome: string,
  backfillStatus: string,
  indexedIds: readonly string[]
): void {
  mkdirSync(codexHome, { recursive: true })
  const db = new SyncDatabase(join(codexHome, 'state_5.sqlite'))
  try {
    db.exec(`
      CREATE TABLE backfill_state (id INTEGER PRIMARY KEY, status TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL);
    `)
    db.prepare('INSERT INTO backfill_state (id, status, updated_at) VALUES (1, ?, ?)').run(
      backfillStatus,
      1
    )
    const insert = db.prepare('INSERT INTO threads (id, rollout_path) VALUES (?, ?)')
    for (const id of indexedIds) {
      insert.run(id, '')
    }
  } finally {
    db.close()
  }
}

describe('Codex session index heal filtering and batching', () => {
  it('orders a 130,000-thread recovery pass without spreading the merge buffer into a call', async () => {
    const candidates = Array.from({ length: 130_000 }, (_, index) => ({
      threadId: makeThreadId(index),
      rolloutStamp: index.toString().padStart(6, '0')
    }))
    const ordered = await prepareDueHealCandidates(
      candidates,
      { v: 1, systemSessionsRoot: '/unused', failed: {} },
      0,
      () => false
    )
    expect(ordered?.map((thread) => thread.threadId)).toEqual(
      candidates.toReversed().map((thread) => thread.threadId)
    )
  })

  it('publishes rollouts while heal state is unreadable and certifies after the state is readable', async () => {
    const root = makeTempDir('orca-unreadable-heal-')
    const managedSessionsRoot = join(root, 'managed', 'sessions')
    const codexHome = join(root, 'codex')
    const systemSessionsRoot = join(codexHome, 'sessions')
    const markerPath = join(root, 'state', 'backfill-complete.json')
    const healStatePath = join(root, 'state', 'index-heal-state.json')
    const auditPath = join(root, 'state', 'audit.jsonl')
    const id = makeThreadId(0)
    const rollout = join('2026', '01', '01', `rollout-2026-01-01T10-00-00-${id}.jsonl`)
    writeRollout(join(managedSessionsRoot, rollout), id, 'cli')
    writeStateDb(codexHome, 'complete', [id])
    // Reading a directory as a file fails even when tests run with administrator privileges.
    mkdirSync(healStatePath, { recursive: true })
    writeFileSync(auditPath, '{}\n')
    markCodexSessionBackfillMarkerPending(markerPath, systemSessionsRoot, [['2026', '01', '01']])
    const pendingMarker = readFileSync(markerPath, 'utf-8')
    const paths = { managedSessionsRoot, systemSessionsRoot, markerPath }
    const options = {
      healOptions: {
        readIndexedThreads: async (home: string, ids: readonly string[]) =>
          readCodexStateDbIndexedThreads(home, null, ids)
      }
    }

    const first = await runCodexSessionBackfillAndHealPass(paths, options)
    expect(first).toMatchObject({ linkedFiles: 1, healOutcome: 'aborted' })
    expect(existsSync(join(systemSessionsRoot, rollout))).toBe(true)
    expect(readFileSync(markerPath, 'utf-8')).toBe(pendingMarker)
    expect(existsSync(auditPath)).toBe(true)
    expect(existsSync(healStatePath)).toBe(true)

    rmSync(healStatePath, { recursive: true })
    const recovered = await runCodexSessionBackfillAndHealPass(paths, options)
    expect(recovered).toMatchObject({ skippedExistingFiles: 1, healOutcome: 'completed' })
    expect(readFileSync(markerPath, 'utf-8')).not.toBe(pendingMarker)
    expect(readFileSync(auditPath, 'utf-8')).toBe('{}\n')
  })

  it('queries >500 thread ids across SQLite chunks and skips already-indexed and internal rollouts while keeping exec/subagent parity', async () => {
    const root = makeTempDir('orca-heal-filter-')
    const codexHome = join(root, 'codex')
    const sessionsRoot = join(codexHome, 'sessions')
    const stateDir = join(root, 'state')
    mkdirSync(sessionsRoot, { recursive: true })
    mkdirSync(stateDir, { recursive: true })

    const indexedIds: string[] = []
    const candidates: PendingHealThread[] = []
    // 520 already-indexed threads (crosses the 500-param SQLite chunk boundary)
    for (let i = 0; i < 520; i += 1) {
      const id = makeThreadId(i)
      indexedIds.push(id)
      const target = join(
        sessionsRoot,
        '2026',
        '01',
        '01',
        `rollout-2026-01-01T10-00-00-${id}.jsonl`
      )
      candidates.push({ threadId: id, rolloutStamp: '2026-01-01T10-00-00', rolloutPath: target })
    }
    // 4 unindexed rollouts with distinct sources
    const unindexedCases: { index: number; source: unknown; expectHeal: boolean }[] = [
      { index: 600, source: 'internal', expectHeal: false },
      { index: 601, source: 'exec', expectHeal: true },
      {
        index: 602,
        source: { subagent: { thread_spawn: { parent_thread_id: makeThreadId(1) } } },
        expectHeal: true
      },
      { index: 603, source: 'cli', expectHeal: true }
    ]
    for (const entry of unindexedCases) {
      const id = makeThreadId(entry.index)
      const target = join(
        sessionsRoot,
        '2026',
        '01',
        '01',
        `rollout-2026-01-01T10-00-00-${id}.jsonl`
      )
      writeRollout(target, id, entry.source)
      candidates.push({ threadId: id, rolloutStamp: '2026-01-01T10-00-00', rolloutPath: target })
    }

    writeStateDb(codexHome, 'complete', indexedIds)
    const paths: CodexSessionIndexHealPaths = {
      systemSessionsRoot: sessionsRoot,
      healStatePath: join(stateDir, 'index-heal-state.json')
    }

    const healedIds: string[] = []
    let spawns = 0
    const options: CodexSessionIndexHealOptions = {
      readIndexedThreads: async (home, ids) => readCodexStateDbIndexedThreads(home, null, ids),
      buildInvocation: (_home, timeoutMs) => ({
        command: 'codex',
        args: [],
        cliPath: null,
        timeoutMs
      }),
      runSession: async (_inv, body) => {
        spawns += 1
        await body({
          request: async (_method, params) => {
            if (
              typeof params === 'object' &&
              params !== null &&
              'threadId' in params &&
              typeof params.threadId === 'string'
            ) {
              healedIds.push(params.threadId)
            }
            return {}
          },
          notify: () => undefined
        })
      }
    }

    const summary = await runCodexSessionIndexHeal(paths, candidates, options)
    expect(summary).toMatchObject({
      outcome: 'completed',
      pendingThreads: 3,
      healedThreads: 3,
      missingThreads: 0,
      failedThreads: 0
    })
    expect(spawns).toBe(1)
    expect(new Set(healedIds)).toEqual(
      new Set([makeThreadId(601), makeThreadId(602), makeThreadId(603)])
    )
    expect(existsSync(paths.healStatePath)).toBe(false)
  })

  it('skips the heal without certifying the backfill marker when Codex backfill_state is incomplete', async () => {
    const root = makeTempDir('orca-heal-incomplete-')
    const managedRoot = join(root, 'managed', 'sessions')
    const codexHome = join(root, 'codex')
    const sessionsRoot = join(codexHome, 'sessions')
    const stateDir = join(root, 'state')
    mkdirSync(sessionsRoot, { recursive: true })
    mkdirSync(stateDir, { recursive: true })

    const id = makeThreadId(1)
    const managedFile = join(
      managedRoot,
      '2026',
      '01',
      '01',
      `rollout-2026-01-01T10-00-00-${id}.jsonl`
    )
    writeRollout(managedFile, id, 'cli')
    writeStateDb(codexHome, 'running', [])

    const markerPath = join(stateDir, 'backfill-complete.json')
    let spawns = 0
    const summary = await runCodexSessionBackfillAndHealPass(
      { managedSessionsRoot: managedRoot, systemSessionsRoot: sessionsRoot, markerPath },
      {
        healOptions: {
          readIndexedThreads: async (home, ids) => readCodexStateDbIndexedThreads(home, null, ids),
          buildInvocation: (_home, timeoutMs) => ({
            command: 'codex',
            args: [],
            cliPath: null,
            timeoutMs
          }),
          runSession: async () => {
            spawns += 1
          }
        }
      }
    )

    expect(summary?.healOutcome).toBe('backfill-incomplete')
    expect(summary?.stopped).toBe(false)
    expect(spawns).toBe(0)
    expect(existsSync(markerPath)).toBe(false)
  })

  it('falls back to healing candidates when the foreign SQLite reader worker dies mid-read', async () => {
    const root = makeTempDir('orca-heal-worker-crash-')
    const codexHome = join(root, 'codex')
    const sessionsRoot = join(codexHome, 'sessions')
    const stateDir = join(root, 'state')
    mkdirSync(sessionsRoot, { recursive: true })
    mkdirSync(stateDir, { recursive: true })

    const id = makeThreadId(7)
    const target = join(sessionsRoot, '2026', '01', '01', `rollout-2026-01-01T10-00-00-${id}.jsonl`)
    writeRollout(target, id, 'cli')
    writeStateDb(codexHome, 'complete', [id])

    const worker = inProcessWorker<ForeignSqliteReaderRequest>(handleForeignSqliteReaderRequest)
    worker.controls.crashesOn = (request) => request.kind === 'codexStateDbIndexedThreads'
    client = new ForeignSqliteReaderClient({ workerFactory: worker.factory, log: () => {} })
    offMainInternals.setDependenciesForTests({
      readIndexedThreadsWorker: (req) => client!.readCodexStateDbIndexedThreads(req)
    })

    // Worker died mid-read -> off-main returns unreadable instead of throwing or blocking main.
    const dbRead = await readCodexStateDbIndexedThreadsOffMain(codexHome, [id])
    expect(dbRead.kind).toBe('unreadable')

    const paths: CodexSessionIndexHealPaths = {
      systemSessionsRoot: sessionsRoot,
      healStatePath: join(stateDir, 'index-heal-state.json')
    }

    let spawns = 0
    const summary = await runCodexSessionIndexHeal(
      paths,
      [{ threadId: id, rolloutStamp: '2026-01-01T10-00-00', rolloutPath: target }],
      {
        buildInvocation: (_home, timeoutMs) => ({
          command: 'codex',
          args: [],
          cliPath: null,
          timeoutMs
        }),
        runSession: async (_inv, body) => {
          spawns += 1
          await body({ request: async () => ({}), notify: () => undefined })
        }
      }
    )
    expect(summary).toMatchObject({ outcome: 'completed', healedThreads: 1 })
    expect(spawns).toBe(1)
  })

  it('reuses the filter in account history heal and clears markers for already-indexed and internal rollouts without spawning', async () => {
    const root = makeTempDir('orca-account-heal-')
    const storeHome = join(root, 'store')
    const idIndexed = makeThreadId(10)
    const idInternal = makeThreadId(11)
    const idNeedsHeal = makeThreadId(12)
    const nameIndexed = `rollout-2026-01-01T10-00-00-${idIndexed}.jsonl`
    const nameInternal = `rollout-2026-01-01T10-00-01-${idInternal}.jsonl`
    const nameNeedsHeal = `rollout-2026-01-01T10-00-02-${idNeedsHeal}.jsonl`

    writeRollout(join(storeHome, 'sessions', '2026', '01', '01', nameIndexed), idIndexed, 'cli')
    writeRollout(
      join(storeHome, 'sessions', '2026', '01', '01', nameInternal),
      idInternal,
      'internal'
    )
    writeRollout(
      join(storeHome, 'sessions', '2026', '01', '01', nameNeedsHeal),
      idNeedsHeal,
      'exec'
    )
    writeStateDb(storeHome, 'complete', [idIndexed])

    const cleared: string[] = []
    const healed: string[] = []
    let spawns = 0
    const ok = await healCodexIndexPendingRollouts({
      storeHome,
      rolloutNames: [nameIndexed, nameInternal, nameNeedsHeal],
      clear: async (names) => {
        cleared.push(...names)
      },
      options: {
        readIndexedThreads: async (home, ids) => readCodexStateDbIndexedThreads(home, null, ids),
        buildInvocation: (_home, timeoutMs) => ({
          command: 'codex',
          args: [],
          cliPath: null,
          timeoutMs
        }),
        runSession: async (_inv, body) => {
          spawns += 1
          await body({
            request: async (_method, params) => {
              if (
                typeof params === 'object' &&
                params !== null &&
                'threadId' in params &&
                typeof params.threadId === 'string'
              ) {
                healed.push(params.threadId)
              }
              return {}
            },
            notify: () => undefined
          })
        }
      }
    })

    expect(ok).toBe(true)
    expect(spawns).toBe(1)
    expect(healed).toEqual([idNeedsHeal])
    expect(new Set(cleared)).toEqual(new Set([nameIndexed, nameInternal, nameNeedsHeal]))
  })

  it('certifies backfill marker after heal, skips old dates on new sessions, retries failures daily and leaves legacy files intact', async () => {
    const root = makeTempDir('orca-heal-inline-')
    const managedRoot = join(root, 'managed', 'sessions')
    const codexHome = join(root, 'codex')
    const sessionsRoot = join(codexHome, 'sessions')
    const stateDir = join(root, 'state')
    mkdirSync(sessionsRoot, { recursive: true })
    mkdirSync(stateDir, { recursive: true })

    const oldDates: [string, string, string][] = [
      ['2025', '12', '01'],
      ['2026', '01', '01'],
      ['2026', '01', '02']
    ]
    const oldIds = [makeThreadId(1), makeThreadId(2), makeThreadId(3)]
    for (const [i, id] of oldIds.entries()) {
      const [y, m, d] = oldDates[i]
      writeRollout(
        join(managedRoot, y, m, d, `rollout-${y}-${m}-${d}T10-00-0${i}-${id}.jsonl`),
        id,
        'cli'
      )
    }
    const failId = makeThreadId(42)
    writeRollout(
      join(managedRoot, '2026', '01', '02', `rollout-2026-01-02T10-00-09-${failId}.jsonl`),
      failId,
      'cli'
    )
    writeStateDb(codexHome, 'complete', oldIds)
    const legacyFiles = ['audit.jsonl', 'index-heal-ledger.jsonl', 'index-heal-complete.json'].map(
      (name) => join(stateDir, name)
    )
    for (const file of legacyFiles) {
      writeFileSync(file, '{"v":3}\n')
    }
    const paths = {
      managedSessionsRoot: managedRoot,
      systemSessionsRoot: sessionsRoot,
      markerPath: join(stateDir, 'backfill-complete.json')
    }
    const healStatePath = join(stateDir, 'index-heal-state.json')

    let now = 1_700_000_000_000
    let spawns = 0
    let failMode: 'fail' | 'missing' = 'fail'
    const queriedBatches: string[][] = []
    const healOptions: CodexSessionIndexHealOptions = {
      now: () => now,
      readIndexedThreads: async (home, ids) => {
        queriedBatches.push([...ids])
        return readCodexStateDbIndexedThreads(home, null, ids)
      },
      buildInvocation: (_home, timeoutMs) => ({
        command: 'codex',
        args: [],
        cliPath: null,
        timeoutMs
      }),
      runSession: async (_inv, body) => {
        spawns += 1
        await body({
          request: async (_m, params) => {
            if (params && 'threadId' in params && params.threadId === failId) {
              throw new Error(
                failMode === 'fail'
                  ? 'codex app-server thread/read failed: malformed'
                  : 'codex app-server thread/read failed: no rollout found'
              )
            }
            return {}
          },
          notify: () => undefined
        })
      }
    }

    // Upgrade pass runs full scan, records failure in index-heal-state.json, certifies the backfill marker, and leaves the legacy files intact.
    await runCodexSessionBackfillAndHealPass(paths, { healOptions })
    expect(queriedBatches[0]).toHaveLength(4)
    expect(spawns).toBe(1)
    expect(existsSync(paths.markerPath)).toBe(true)
    for (const file of legacyFiles) {
      expect(readFileSync(file, 'utf-8')).toBe('{"v":3}\n')
    }
    expect(JSON.parse(readFileSync(healStatePath, 'utf-8'))).toHaveProperty('failed', {
      [failId]: {
        retryAt: now + HEAL_FAILED_THREAD_RETRY_INTERVAL_MS,
        rolloutName: `rollout-2026-01-02T10-00-09-${failId}.jsonl`
      }
    })

    // Pane exit 1 hour later with 1 new session skips old dates and does not retry failId yet.
    now += 60 * 60 * 1000
    const newId = makeThreadId(99)
    writeRollout(
      join(managedRoot, '2026', '01', '03', `rollout-2026-01-03T10-00-00-${newId}.jsonl`),
      newId,
      'cli'
    )
    markCodexSessionBackfillMarkerPending(paths.markerPath, sessionsRoot, [['2026', '01', '03']])
    const bounded = await runCodexSessionBackfillAndHealPass(paths, {
      boundedScan: true,
      ignoreCompletionMarker: true,
      healOptions
    })
    expect(bounded).toMatchObject({ linkedFiles: 1, healOutcome: 'completed', healedThreads: 1 })
    expect(queriedBatches[1]).toContain(newId)
    expect(queriedBatches[1]).not.toContain(oldIds[0])
    expect(queriedBatches[1]).not.toContain(failId)
    expect(spawns).toBe(2)

    // A day later, due failure is retried even with no new scan dates and pruned once gone.
    now += HEAL_FAILED_THREAD_RETRY_INTERVAL_MS
    failMode = 'missing'
    await runCodexSessionBackfillAndHealPass(paths, { healOptions })
    expect(spawns).toBe(3)
    expect(JSON.parse(readFileSync(healStatePath, 'utf-8'))).toHaveProperty('failed', {})

    writeFileSync(
      healStatePath,
      JSON.stringify({ v: 1, systemSessionsRoot: sessionsRoot, failed: null })
    )
    const recoveredInvalidMap = await runCodexSessionBackfillAndHealPass(paths, { healOptions })
    expect(recoveredInvalidMap?.scannedFiles).toBeGreaterThanOrEqual(4)
    expect(JSON.parse(readFileSync(healStatePath, 'utf-8'))).toHaveProperty('failed', {})

    // Corrupt heal state triggers a recovery full scan and rewrites clean state.
    writeFileSync(healStatePath, '{corrupt-json')
    const recovered = await runCodexSessionBackfillAndHealPass(paths, { healOptions })
    expect(recovered?.scannedFiles).toBeGreaterThanOrEqual(4)
    expect(JSON.parse(readFileSync(healStatePath, 'utf-8'))).toHaveProperty('failed', {})

    // Expired unsupportedAt with 0 candidates is cleared instead of looping full scans.
    writeFileSync(
      healStatePath,
      JSON.stringify({ v: 1, systemSessionsRoot: sessionsRoot, unsupportedAt: 1_000, failed: {} })
    )
    await runCodexSessionIndexHeal({ systemSessionsRoot: sessionsRoot, healStatePath }, [], {
      now: () => now
    })
    expect(JSON.parse(readFileSync(healStatePath, 'utf-8'))).not.toHaveProperty('unsupportedAt')

    // Cap drops oldest entries above 2,000, and bounded overflow chunks do not renew backoff early.
    const overCap = Object.fromEntries(
      Array.from({ length: HEAL_FAILED_STATE_MAX_ENTRIES + 5 }, (_, i) => [
        makeThreadId(i),
        now + 1_000 + i
      ])
    )
    const capped = capFailedHealEntries(overCap)
    expect(Object.keys(capped)).toHaveLength(HEAL_FAILED_STATE_MAX_ENTRIES)
    expect(capped[makeThreadId(0)]).toBeUndefined()
    expect(capped[makeThreadId(HEAL_FAILED_STATE_MAX_ENTRIES + 4)]).toBe(
      now + 1_000 + HEAL_FAILED_STATE_MAX_ENTRIES + 4
    )
    writeFileSync(
      healStatePath,
      JSON.stringify({ v: 1, systemSessionsRoot: sessionsRoot, failed: capped })
    )
    const overflowChunk = await runCodexSessionIndexHeal(
      { systemSessionsRoot: sessionsRoot, healStatePath },
      [{ threadId: makeThreadId(9999), rolloutStamp: '2026-01-01T00-00-00' }],
      {
        now: () => now,
        hasMoreRecoveryChunks: true,
        readIndexedThreads: async () => ({ kind: 'missing' }),
        isInternalSourceRollout: async () => false,
        buildInvocation: (_h, timeoutMs) => ({
          command: 'codex',
          args: [],
          cliPath: null,
          timeoutMs
        }),
        runSession: async (_inv, body) =>
          body({
            request: async () => {
              throw new Error('codex app-server thread/read failed: malformed')
            },
            notify: () => undefined
          })
      }
    )
    expect(overflowChunk.failedThreads).toBe(1)
    expect(JSON.parse(readFileSync(healStatePath, 'utf-8'))).toMatchObject({
      overflowRetryAt: now
    })
  })

  it('checks a due rollout source after the original header was unavailable', async () => {
    const root = makeTempDir('orca-retry-filter-')
    const systemSessionsRoot = join(root, 'codex', 'sessions')
    const healStatePath = join(root, 'state', 'index-heal-state.json')
    const paths = { systemSessionsRoot, healStatePath }
    const threadId = makeThreadId(99)
    const rolloutStamp = '2026-01-01T10-00-00'
    const rolloutPath = join(
      systemSessionsRoot,
      '2026',
      '01',
      '02',
      `rollout-${rolloutStamp}-${threadId}.jsonl`
    )
    let now = 1_700_000_000_000
    const options: CodexSessionIndexHealOptions = {
      now: () => now,
      readIndexedThreads: async () => ({ kind: 'missing' }),
      runSession: async (_invocation, body) =>
        body({
          request: async () => {
            throw new Error('codex app-server thread/read failed: malformed')
          },
          notify: () => undefined
        })
    }
    const first = await runCodexSessionIndexHeal(
      paths,
      [{ threadId, rolloutPath, rolloutStamp }],
      options
    )
    expect(first.failedThreads).toBe(1)

    writeRollout(rolloutPath, threadId, 'internal')
    writeFileSync(`${rolloutPath}.zst`, zstdCompressSync(readFileSync(rolloutPath)))
    rmSync(rolloutPath)
    now += HEAL_FAILED_THREAD_RETRY_INTERVAL_MS
    const retry = await runCodexSessionIndexHeal(paths, [], options)
    expect(retry).toMatchObject({ outcome: 'completed', pendingThreads: 0, failedThreads: 0 })
    expect(JSON.parse(readFileSync(healStatePath, 'utf-8'))).toHaveProperty('failed', {})

    const otherHome = join(root, 'other-codex')
    const otherRollout = join(
      otherHome,
      'sessions',
      '2026',
      '02',
      '01',
      `rollout-${rolloutStamp}-${threadId}.jsonl`
    )
    writeRollout(otherRollout, threadId, 'cli')
    const other = await filterPendingCodexHealThreads(
      otherHome,
      [{ threadId, rolloutPaths: [otherRollout] }],
      { readIndexedThreads: options.readIndexedThreads }
    )
    expect(other.toHeal.map((candidate) => candidate.threadId)).toEqual([threadId])
  })

  it('settles archived and due threads without relinking or clearing pending overflow discovery', async () => {
    const root = makeTempDir('orca-heal-archive-')
    const managedSessionsRoot = join(root, 'managed', 'sessions')
    const codexHome = join(root, 'codex')
    const systemSessionsRoot = join(codexHome, 'sessions')
    const stateDir = join(root, 'state')
    const markerPath = join(stateDir, 'backfill-complete.json')
    const archivedId = makeThreadId(0)
    const dueId = makeThreadId(1)
    const name = `rollout-2026-01-01T10-00-00-${archivedId}.jsonl`
    const dated = join('2026', '01', '01', name)
    writeRollout(join(managedSessionsRoot, dated), archivedId, 'cli')
    writeRollout(join(codexHome, 'archived_sessions', name), archivedId, 'cli')
    const now = 1_700_000_000_000
    const overflowRetryAt = now + 60_000
    const healStatePath = join(stateDir, 'index-heal-state.json')
    mkdirSync(stateDir)
    writeFileSync(
      healStatePath,
      JSON.stringify({ v: 1, systemSessionsRoot, overflowRetryAt, failed: { [dueId]: now } })
    )
    const read: unknown[] = []
    const result = await runCodexSessionBackfillAndHealPass(
      { managedSessionsRoot, systemSessionsRoot, markerPath },
      {
        healOptions: {
          now: () => now,
          readIndexedThreads: async () => ({ kind: 'missing' }),
          runSession: async (_invocation, body) =>
            body({
              request: async (_method, params) => {
                read.push(params)
              },
              notify: () => undefined
            })
        }
      }
    )
    expect(result).toMatchObject({ skippedArchivedFiles: 1, linkedFiles: 0, healedThreads: 2 })
    expect(read).toEqual([{ threadId: archivedId }, { threadId: dueId }])
    expect(existsSync(join(systemSessionsRoot, dated))).toBe(false)
    const saved: unknown = JSON.parse(readFileSync(healStatePath, 'utf-8'))
    expect(saved).toHaveProperty('overflowRetryAt', overflowRetryAt)
    expect(saved).toHaveProperty('failed', {})
  })

  it('caps 250-read batch session timeout at 115s and bounds individual thread/read calls', async () => {
    const root = makeTempDir('orca-heal-timeout-')
    const codexHome = join(root, 'codex')
    const sessionsRoot = join(codexHome, 'sessions')
    const stateDir = join(root, 'state')
    mkdirSync(sessionsRoot, { recursive: true })
    mkdirSync(stateDir, { recursive: true })

    const candidates: PendingHealThread[] = Array.from({ length: 250 }, (_, i) => ({
      threadId: makeThreadId(i),
      rolloutStamp: '2026-01-01T10-00-00',
      rolloutPath: join(
        sessionsRoot,
        '2026',
        '01',
        '01',
        `rollout-2026-01-01T10-00-00-${makeThreadId(i)}.jsonl`
      )
    }))
    const paths: CodexSessionIndexHealPaths = {
      systemSessionsRoot: sessionsRoot,
      healStatePath: join(stateDir, 'index-heal-state.json')
    }

    const batchTimeouts: number[] = []
    const requestTimeouts: (number | null | undefined)[] = []
    const summary = await runCodexSessionIndexHeal(paths, candidates, {
      readIndexedThreads: async () => ({ kind: 'missing' }),
      isInternalSourceRollout: async () => false,
      buildInvocation: (_home, timeoutMs) => {
        batchTimeouts.push(timeoutMs)
        return { command: 'codex', args: [], cliPath: null, timeoutMs }
      },
      runSession: async (_inv, body) =>
        body({
          request: async (_method, _params, opts) => {
            requestTimeouts.push(opts?.timeoutMs)
            return {}
          },
          notify: () => undefined
        })
    })

    expect(summary).toMatchObject({ outcome: 'completed', healedThreads: 250 })
    expect(batchTimeouts).toEqual([115_000])
    expect(requestTimeouts[0]).toBe(15_000)
  })

  it('falls back to unreadable when multiple state_*.sqlite versions coexist after a downgrade', () => {
    const root = makeTempDir('orca-heal-downgrade-')
    const codexHome = join(root, 'codex')
    writeStateDb(codexHome, 'complete', [makeThreadId(1)])
    const olderDb = new SyncDatabase(join(codexHome, 'state_4.sqlite'))
    olderDb.exec('CREATE TABLE threads (id TEXT PRIMARY KEY)')
    olderDb.close()

    const result = readCodexStateDbIndexedThreads(codexHome, null, [makeThreadId(1)])
    expect(result.kind).toBe('unreadable')
  })

  it('stops WSL marker cleanup between batches when the distro stops or cancellation trips', async () => {
    const names = Array.from({ length: 250 }, (_, i) => `rollout-${i}.jsonl`)
    let launched = 0
    let running = true

    await expect(
      wslHistoryInternals.clearPendingMarkers(
        'Ubuntu',
        '/home/me/.codex/pending',
        names,
        async () => {
          if (!running) {
            throw new Error('distro stopped')
          }
        },
        () => false,
        async () => {
          launched += 1
          running = false
          return { code: 0, stdout: '', stderr: '', timedOut: false, environmentResolved: false }
        }
      )
    ).rejects.toThrow('distro stopped')

    expect(launched).toBe(1)
  })

  it('ignores host CODEX_SQLITE_HOME when querying indexed threads for a WSL home', async () => {
    const prevSqliteHome = process.env.CODEX_SQLITE_HOME
    process.env.CODEX_SQLITE_HOME = 'C:\\Users\\me\\codex-sqlite'
    try {
      const seen: { codexHomePath: string; sqliteHomeEnv: string | null }[] = []
      offMainInternals.setDependenciesForTests({
        isDistroBlocked: async () => false,
        readIndexedThreadsWorker: async (request) => {
          seen.push({
            codexHomePath: request.codexHomePath,
            sqliteHomeEnv: request.sqliteHomeEnv
          })
          return { kind: 'ok', indexedIds: [] }
        }
      })
      const wslHome = '\\\\wsl.localhost\\Ubuntu\\home\\me\\.codex'
      await readCodexStateDbIndexedThreadsOffMain(wslHome, [makeThreadId(1)])
      await readCodexStateDbIndexedThreadsOffMain('/Users/me/.codex', [makeThreadId(1)])
      expect(seen).toEqual([
        { codexHomePath: wslHome, sqliteHomeEnv: null },
        { codexHomePath: '/Users/me/.codex', sqliteHomeEnv: 'C:\\Users\\me\\codex-sqlite' }
      ])
    } finally {
      if (prevSqliteHome === undefined) {
        delete process.env.CODEX_SQLITE_HOME
      } else {
        process.env.CODEX_SQLITE_HOME = prevSqliteHome
      }
    }
  })
})
