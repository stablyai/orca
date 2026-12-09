import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readCodexStateThreadInfo } from '../../../foreign-sqlite-readers/readers/codex-state-thread-info'
import SyncDatabase from '../../../sqlite/sync-database'
import { backfillManagedCodexSessionsIntoSystemHome } from '../backfill/codex-session-backfill'
import { createCodexSessionBackfillAuditPass } from '../backfill/codex-session-backfill-audit-pass'
import {
  listBoundedArchivedCodexSessions,
  resetArchivedCodexDiscoveryCacheForTest
} from './codex-archived-rollout-discovery'
import { deleteCodexRolloutsPermanently } from './codex-rollout-permanent-delete'
import { createCodexRolloutStateReconciler } from './codex-rollout-state-reconciliation'

const OLD_DATE = new Date('2026-01-01T12:00:00.000Z')
const NOW_MS = new Date('2026-01-10T12:00:00.000Z').getTime()
const DATED = ['sessions', '2026', '11', '01']
const uuid = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
const named = (id: string, ext = '.jsonl') => `rollout-2026-11-01T10-00-00-${id}${ext}`
const body = (cwd: string) =>
  `${JSON.stringify({
    type: 'session_meta',
    payload: { id: 't', cwd, cli_version: '0.166.0', history_mode: 'legacy' }
  })}\n${JSON.stringify({ type: 'response_item', payload: { type: 'message' } })}\n`

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), 'orca-codex-arch-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'ud'))
  vi.stubEnv('CODEX_SQLITE_HOME', '')
  resetArchivedCodexDiscoveryCacheForTest()
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

const write = (p: string, data: string | Buffer) => {
  fs.mkdirSync(dirname(p), { recursive: true })
  fs.writeFileSync(p, data)
  fs.utimesSync(p, OLD_DATE, OLD_DATE)
  return p
}

describe('Codex backfill archive preservation & bounded archived discovery (#59100)', () => {
  it('keeps plain and .zst archived sessions out of sessions/ and recognizes plain/.zst twins symmetrically', async () => {
    const managed = join(root, 'managed')
    const system = join(root, 'system')
    const plainName = named(uuid(1))
    const zstArchivedBase = named(uuid(2))
    const existingBase = named(uuid(3))
    const activeName = named(uuid(4))

    write(join(managed, ...DATED, plainName), body('/gone'))
    write(join(managed, ...DATED, zstArchivedBase), body('/gone'))
    write(join(managed, ...DATED, existingBase), body('/gone'))
    write(join(managed, ...DATED, activeName), body('/gone'))

    write(join(system, 'archived_sessions', plainName), body('/gone'))
    write(
      join(system, 'archived_sessions', `${zstArchivedBase}.zst`),
      zstdCompressSync(Buffer.from(body('/gone')))
    )
    write(
      join(system, ...DATED, `${existingBase}.zst`),
      zstdCompressSync(Buffer.from(body('/gone')))
    )

    const summary = await backfillManagedCodexSessionsIntoSystemHome({
      managedSessionsRoot: join(managed, 'sessions'),
      systemSessionsRoot: join(system, 'sessions'),
      auditLogPath: join(root, 'audit.jsonl'),
      markerPath: join(root, 'marker.json')
    })

    expect(summary.skippedArchivedFiles).toBe(2)
    expect(summary.skippedExistingFiles).toBe(1)
    expect(summary.linkedFiles + summary.copiedFiles).toBe(1)
    expect(fs.existsSync(join(system, ...DATED, plainName))).toBe(false)
    expect(fs.existsSync(join(system, ...DATED, zstArchivedBase))).toBe(false)
    expect(fs.existsSync(join(system, ...DATED, existingBase))).toBe(false)
    expect(fs.existsSync(join(system, ...DATED, activeName))).toBe(true)

    const pass = await createCodexSessionBackfillAuditPass(join(root, 'audit-zst.jsonl'))
    const zstSource = write(
      join(managed, ...DATED, `${activeName}.zst`),
      zstdCompressSync(Buffer.from(body('/gone')))
    )
    expect(
      await pass.probeTargetOrSkip(
        summary,
        join(system, 'sessions'),
        zstSource,
        join(system, ...DATED, `${activeName}.zst`)
      )
    ).toBe(true)
    expect(summary.skippedExistingFiles).toBe(2)
  })

  it('rotates bounded discovery past cap across sweeps and skips protected roots and symlinks', async () => {
    const home = join(root, 'codex')
    const prot = join(root, 'protected')
    const protHome = join(root, 'prot-home')
    const gone = join(root, 'gone-ws')
    const files = [1, 2, 3, 4, 5].map((n) =>
      write(
        join(home, 'archived_sessions', named(uuid(n), n === 5 ? '.jsonl.zst' : '.jsonl')),
        n === 5 ? zstdCompressSync(Buffer.from(body(gone))) : body(gone)
      )
    )
    write(join(prot, 'archived_sessions', named(uuid(99))), body(gone))
    if (process.platform !== 'win32') {
      fs.mkdirSync(protHome, { recursive: true })
      fs.symlinkSync(join(prot, 'archived_sessions'), join(protHome, 'archived_sessions'))
      fs.symlinkSync(files[0], join(home, 'archived_sessions', named(uuid(98))))
    }

    const found = new Set<string>()
    for (let pass = 0; pass < 3; pass += 1) {
      const batch = await listBoundedArchivedCodexSessions({
        homes: [home, protHome],
        protectedRoots: [prot],
        scopePaths: [gone],
        existingFilePaths: [],
        now: NOW_MS,
        maxInspections: 2
      })
      expect(batch.length).toBeLessThanOrEqual(2)
      for (const item of batch) {
        found.add(item.filePath)
      }
    }
    expect([...found].sort()).toEqual([...files].sort())

    // Cached entries still count toward the per-sweep lstat inspection bound.
    const cachedPass = await listBoundedArchivedCodexSessions({
      homes: [home],
      protectedRoots: [prot],
      scopePaths: [gone],
      existingFilePaths: [],
      now: NOW_MS,
      maxInspections: 1
    })
    expect(cachedPass.length).toBeLessThanOrEqual(1)

    // Multi-home sweeps rotate the starting home after budget exhaustion so later homes make progress.
    const secondHome = join(root, 'codex-second')
    const secondFile = write(join(secondHome, 'archived_sessions', named(uuid(20))), body(gone))
    resetArchivedCodexDiscoveryCacheForTest()
    const pass1 = await listBoundedArchivedCodexSessions({
      homes: [home, secondHome],
      protectedRoots: [prot],
      scopePaths: [gone],
      existingFilePaths: [],
      now: NOW_MS,
      maxInspections: 1
    })
    expect(pass1.length).toBeLessThanOrEqual(1)
    const pass2 = await listBoundedArchivedCodexSessions({
      homes: [home, secondHome],
      protectedRoots: [prot],
      scopePaths: [gone],
      existingFilePaths: [],
      now: NOW_MS,
      maxInspections: 1
    })
    expect(pass2.map((c) => c.filePath)).toEqual([secondFile])
  })

  it('resolves and reconciles an archived rollout target during permanent deletion', async () => {
    const home = join(root, 'codex')
    fs.mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const archived = write(join(home, 'archived_sessions', named(uuid(50))), body('/gone'))
    const db = new SyncDatabase(join(home, 'state_5.sqlite'))
    db.exec(
      `CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, source TEXT); CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT PRIMARY KEY); INSERT INTO threads VALUES ('${uuid(50)}', '${archived.replace(/'/g, "''")}', '');`
    )
    db.close()

    const calls: string[] = []
    const reconciler = createCodexRolloutStateReconciler({
      readStateThreadInfo: async (dbPath, threadId) => readCodexStateThreadInfo(dbPath, threadId),
      deleteSession: async (a) => {
        calls.push(a.sessionId)
        fs.rmSync(archived, { force: true })
        return { outcome: 'deleted' }
      }
    })
    const res = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: archived }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      undefined,
      async () => true,
      { reconciler }
    )
    expect(res).toEqual({ deleted: 1, failed: 0, freedBytes: body('/gone').length })
    expect(calls).toEqual([uuid(50)])
    expect(fs.existsSync(archived)).toBe(false)
  })
})
