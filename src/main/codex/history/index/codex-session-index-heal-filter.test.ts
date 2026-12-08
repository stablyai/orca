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
})
