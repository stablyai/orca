import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../../sqlite/sync-database'
import { ForeignSqliteReaderClient } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-client'
import { handleForeignSqliteReaderRequest } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-dispatch'
import type { ForeignSqliteReaderRequest } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-protocol'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import { healCodexIndexPendingRollouts } from '../shared-store/codex-account-history-index'
import { _internals as wslHistoryInternals } from '../shared-store/wsl-codex-account-history'
import { _internals as accountHealInternals } from './codex-account-session-index-heal'
import {
  runCodexSessionIndexHeal,
  type CodexSessionIndexHealOptions
} from './codex-session-index-heal'
import type { CodexSessionIndexHealPaths } from './codex-session-index-heal-state'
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
  it('queries >500 thread ids across SQLite chunks and skips already-indexed and internal rollouts while keeping exec/subagent parity', async () => {
    const root = makeTempDir('orca-heal-filter-')
    const codexHome = join(root, 'codex')
    const sessionsRoot = join(codexHome, 'sessions')
    const stateDir = join(root, 'state')
    mkdirSync(sessionsRoot, { recursive: true })
    mkdirSync(stateDir, { recursive: true })

    const indexedIds: string[] = []
    const auditLines: string[] = []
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
      auditLines.push(JSON.stringify({ action: 'hardlink', target, recordId: `r-${i}` }))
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
      auditLines.push(JSON.stringify({ action: 'hardlink', target, recordId: `r-${entry.index}` }))
    }

    writeStateDb(codexHome, 'complete', indexedIds)
    const paths: CodexSessionIndexHealPaths = {
      auditLogPath: join(stateDir, 'audit.jsonl'),
      systemSessionsRoot: sessionsRoot,
      healLedgerPath: join(stateDir, 'index-heal-ledger.jsonl'),
      healMarkerPath: join(stateDir, 'index-heal-complete.json')
    }
    writeFileSync(paths.auditLogPath, `${auditLines.join('\n')}\n`)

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

    const summary = await runCodexSessionIndexHeal(paths, options)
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
    expect(existsSync(paths.healMarkerPath)).toBe(true)
  })

  it('skips the heal without certifying the marker when Codex backfill_state is incomplete', async () => {
    const root = makeTempDir('orca-heal-incomplete-')
    const codexHome = join(root, 'codex')
    const sessionsRoot = join(codexHome, 'sessions')
    const stateDir = join(root, 'state')
    mkdirSync(sessionsRoot, { recursive: true })
    mkdirSync(stateDir, { recursive: true })

    const id = makeThreadId(1)
    const target = join(sessionsRoot, '2026', '01', '01', `rollout-2026-01-01T10-00-00-${id}.jsonl`)
    writeRollout(target, id, 'cli')
    writeStateDb(codexHome, 'running', [])

    const paths: CodexSessionIndexHealPaths = {
      auditLogPath: join(stateDir, 'audit.jsonl'),
      systemSessionsRoot: sessionsRoot,
      healLedgerPath: join(stateDir, 'index-heal-ledger.jsonl'),
      healMarkerPath: join(stateDir, 'index-heal-complete.json')
    }
    writeFileSync(
      paths.auditLogPath,
      `${JSON.stringify({ action: 'hardlink', target, recordId: 'r-1' })}\n`
    )

    let spawns = 0
    const summary = await runCodexSessionIndexHeal(paths, {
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
    })

    expect(summary.outcome).toBe('stopped')
    expect(spawns).toBe(0)
    expect(existsSync(paths.healMarkerPath)).toBe(false)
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
      auditLogPath: join(stateDir, 'audit.jsonl'),
      systemSessionsRoot: sessionsRoot,
      healLedgerPath: join(stateDir, 'index-heal-ledger.jsonl'),
      healMarkerPath: join(stateDir, 'index-heal-complete.json')
    }
    writeFileSync(
      paths.auditLogPath,
      `${JSON.stringify({ action: 'hardlink', target, recordId: 'r-7' })}\n`
    )

    let spawns = 0
    const summary = await runCodexSessionIndexHeal(paths, {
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
    })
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

  it('persists skipped outcomes so a later audit append only queries the new thread id', async () => {
    const root = makeTempDir('orca-heal-skip-persist-')
    const codexHome = join(root, 'codex')
    const sessionsRoot = join(codexHome, 'sessions')
    const stateDir = join(root, 'state')
    mkdirSync(sessionsRoot, { recursive: true })
    mkdirSync(stateDir, { recursive: true })

    const oldIds = [makeThreadId(1), makeThreadId(2), makeThreadId(3)]
    const auditLines = oldIds.map((id, i) =>
      JSON.stringify({
        action: 'hardlink',
        target: join(
          sessionsRoot,
          '2026',
          '01',
          '01',
          `rollout-2026-01-01T10-00-0${i}-${id}.jsonl`
        ),
        recordId: `r-${i}`
      })
    )
    writeStateDb(codexHome, 'complete', oldIds)
    const paths: CodexSessionIndexHealPaths = {
      auditLogPath: join(stateDir, 'audit.jsonl'),
      systemSessionsRoot: sessionsRoot,
      healLedgerPath: join(stateDir, 'index-heal-ledger.jsonl'),
      healMarkerPath: join(stateDir, 'index-heal-complete.json')
    }
    writeFileSync(paths.auditLogPath, `${auditLines.join('\n')}\n`)

    const queriedBatches: string[][] = []
    const options: CodexSessionIndexHealOptions = {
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
      runSession: async (_inv, body) => body({ request: async () => ({}), notify: () => undefined })
    }

    await runCodexSessionIndexHeal(paths, options)
    expect(queriedBatches).toHaveLength(1)
    expect(queriedBatches[0]).toHaveLength(3)

    // Append 1 new session to audit.jsonl: the next pass must query ONLY the 1 new threadId.
    const newId = makeThreadId(99)
    const newTarget = join(
      sessionsRoot,
      '2026',
      '01',
      '02',
      `rollout-2026-01-02T10-00-00-${newId}.jsonl`
    )
    writeRollout(newTarget, newId, 'cli')
    writeFileSync(
      paths.auditLogPath,
      `${[...auditLines, JSON.stringify({ action: 'hardlink', target: newTarget, recordId: 'r-99' })].join('\n')}\n`
    )

    const summary = await runCodexSessionIndexHeal(paths, options)
    expect(summary).toMatchObject({ outcome: 'completed', pendingThreads: 1, healedThreads: 1 })
    expect(queriedBatches).toHaveLength(2)
    expect(queriedBatches[1]).toEqual([newId])
  })

  it('caps 250-read batch session timeout at 115s and bounds individual thread/read calls', async () => {
    const root = makeTempDir('orca-heal-timeout-')
    const codexHome = join(root, 'codex')
    const sessionsRoot = join(codexHome, 'sessions')
    const stateDir = join(root, 'state')
    mkdirSync(sessionsRoot, { recursive: true })
    mkdirSync(stateDir, { recursive: true })

    const auditLines = Array.from({ length: 250 }, (_, i) =>
      JSON.stringify({
        action: 'hardlink',
        target: join(
          sessionsRoot,
          '2026',
          '01',
          '01',
          `rollout-2026-01-01T10-00-00-${makeThreadId(i)}.jsonl`
        ),
        recordId: `r-${i}`
      })
    )
    const paths: CodexSessionIndexHealPaths = {
      auditLogPath: join(stateDir, 'audit.jsonl'),
      systemSessionsRoot: sessionsRoot,
      healLedgerPath: join(stateDir, 'index-heal-ledger.jsonl'),
      healMarkerPath: join(stateDir, 'index-heal-complete.json')
    }
    writeFileSync(paths.auditLogPath, `${auditLines.join('\n')}\n`)

    const batchTimeouts: number[] = []
    const requestTimeouts: (number | null | undefined)[] = []
    const summary = await runCodexSessionIndexHeal(paths, {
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
