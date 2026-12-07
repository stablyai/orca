import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readCodexStateThreadInfo } from '../../../foreign-sqlite-readers/readers/codex-state-thread-info'
import SyncDatabase from '../../../sqlite/sync-database'
import {
  createCodexRolloutDeleteKeptCounts,
  deleteCodexRolloutsPermanently
} from './codex-rollout-permanent-delete'
import { createCodexRolloutStateReconciler } from './codex-rollout-state-reconciliation'

const WRITTEN = new Date('2026-01-01T12:00:00.000Z')
const DATED = ['sessions', '2026', '11', '01']
const uuid = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
const named = (id: string) => `rollout-2026-11-01T10-00-00-${id}.jsonl`
const BODY = `${JSON.stringify({
  type: 'session_meta',
  payload: {
    session_id: 's',
    id: 't',
    timestamp: WRITTEN.toISOString(),
    cwd: '/gone',
    originator: 'codex_cli_rs',
    cli_version: '0.174.0',
    history_mode: 'legacy'
  }
})}\n`

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), 'orca-codex-rec-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'ud'))
  vi.stubEnv('CODEX_SQLITE_HOME', '')
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

const write = (p: string) => {
  fs.mkdirSync(dirname(p), { recursive: true })
  fs.writeFileSync(p, BODY)
  fs.utimesSync(p, WRITTEN, WRITTEN)
  return p
}
const execDb = (home: string, sql: string) => {
  const db = new SyncDatabase(join(home, 'state_5.sqlite'))
  db.exec(sql)
  db.close()
}
const initDb = (home: string, sql = '') => {
  fs.mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
  execDb(
    home,
    `CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, source TEXT); CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT PRIMARY KEY);${sql}`
  )
}
const readStateThreadInfo = async (dbPath: string, threadId: string) =>
  readCodexStateThreadInfo(dbPath, threadId)
const runDel = (
  paths: string[],
  homes: string[],
  reconciler: ReturnType<typeof createCodexRolloutStateReconciler>,
  opts: {
    protectedRoots?: string[]
    kept?: ReturnType<typeof createCodexRolloutDeleteKeptCounts>
    shouldDelete?: (filePath: string) => boolean
  } = {}
) =>
  deleteCodexRolloutsPermanently(
    paths.map((filePath) => ({ agent: 'codex', filePath })),
    async (t) => opts.shouldDelete?.(t.filePath) ?? true,
    async () => ({ homes, protectedRoots: opts.protectedRoots ?? [] }),
    undefined,
    async () => true,
    { reconciler, kept: opts.kept }
  )

describe('Codex state_*.sqlite reconciliation invariants (#59100)', () => {
  it('never invokes codex delete on a reverted rollout sharing threadId with a live thread', async () => {
    const home = join(root, 'codex')
    const live = write(join(home, ...DATED, named(uuid(1))))
    const reverted = write(join(home, ...DATED, named(`${uuid(1)}_${uuid(2)}`)))
    initDb(home, `INSERT INTO threads VALUES ('${uuid(1)}', '${live.replace(/'/g, "''")}', '');`)
    const cli: string[] = []
    const rec = createCodexRolloutStateReconciler({
      readStateThreadInfo,
      deleteSession: async (a) => (cli.push(a.sessionId), { outcome: 'deleted' })
    })
    expect(await runDel([reverted], [home], rec)).toEqual({
      deleted: 1,
      failed: 0,
      freedBytes: BODY.length
    })
    expect(cli).toEqual([])
    expect([fs.existsSync(live), fs.existsSync(reverted)]).toEqual([true, false])
  })

  it('vets spawned children (compressed .zst twin, null rolloutPath fail-closed, stale DB-only, and leaf-first)', async () => {
    const home = join(root, 'codex')
    const parent = write(join(home, ...DATED, named(uuid(10))))
    const childPlain = join(home, ...DATED, named(uuid(11)))
    const childZst = write(`${childPlain}.zst`)
    const stalePath = join(home, ...DATED, named(uuid(12)))
    const orphanParent = write(join(home, ...DATED, named(uuid(15))))
    initDb(
      home,
      `INSERT INTO threads VALUES ('${uuid(10)}','${parent.replace(/'/g, "''")}',''),('${uuid(11)}','${childPlain.replace(/'/g, "''")}',''),('${uuid(12)}','${stalePath.replace(/'/g, "''")}',''),('${uuid(15)}','${orphanParent.replace(/'/g, "''")}','');` +
        `INSERT INTO thread_spawn_edges VALUES ('${uuid(10)}','${uuid(11)}'),('${uuid(10)}','${uuid(12)}'),('${uuid(15)}','${uuid(16)}');`
    )
    const order: string[] = []
    const rec = createCodexRolloutStateReconciler({
      readStateThreadInfo,
      deleteSession: async (a) => {
        order.push(a.sessionId)
        execDb(
          home,
          `DELETE FROM threads WHERE id='${a.sessionId}'; DELETE FROM thread_spawn_edges WHERE child_thread_id='${a.sessionId}';`
        )
        if (a.sessionId === uuid(10)) {
          fs.rmSync(parent, { force: true })
          fs.rmSync(childZst, { force: true })
        }
        return { outcome: 'deleted' }
      }
    })
    const kept = createCodexRolloutDeleteKeptCounts()
    expect(
      await runDel([parent], [home], rec, { kept, shouldDelete: (p) => p !== childZst })
    ).toEqual({ deleted: 0, failed: 0, freedBytes: 0 })
    expect(await runDel([orphanParent], [home], rec, { kept })).toEqual({
      deleted: 0,
      failed: 0,
      freedBytes: 0
    })
    expect([kept.spawnedChild, order.length]).toEqual([2, 0])

    expect(await runDel([parent], [home], rec)).toEqual({
      deleted: 1,
      failed: 0,
      freedBytes: BODY.length * 2
    })
    expect([order, fs.existsSync(parent), fs.existsSync(childZst)]).toEqual([
      [uuid(10)],
      false,
      false
    ])

    const p2 = write(join(home, ...DATED, named(uuid(13))))
    const c2 = write(join(home, ...DATED, named(uuid(14))))
    execDb(
      home,
      `INSERT INTO threads VALUES ('${uuid(13)}','${p2.replace(/'/g, "''")}',''),('${uuid(14)}','${c2.replace(/'/g, "''")}',''); INSERT INTO thread_spawn_edges VALUES ('${uuid(13)}','${uuid(14)}');`
    )
    order.length = 0
    const rec2 = createCodexRolloutStateReconciler({
      readStateThreadInfo,
      deleteSession: async (a) => {
        order.push(a.sessionId)
        execDb(
          home,
          `DELETE FROM threads WHERE id='${a.sessionId}'; DELETE FROM thread_spawn_edges WHERE child_thread_id='${a.sessionId}';`
        )
        fs.rmSync(a.sessionId === uuid(14) ? c2 : p2, { force: true })
        return { outcome: 'deleted' }
      }
    })
    expect(await runDel([p2, c2], [home], rec2)).toEqual({
      deleted: 2,
      failed: 0,
      freedBytes: BODY.length * 2
    })
    expect(order).toEqual([uuid(14), uuid(13)])
  })

  it('skips via probe or --force mismatch and circuit-breaks repeated CLI timeouts without unlinking', async () => {
    const home = join(root, 'codex')
    const [f1, f2, f3] = [20, 21, 22].map((n) => write(join(home, ...DATED, named(uuid(n)))))
    initDb(home)
    const probeCalls: string[] = []
    const probed = createCodexRolloutStateReconciler({
      readStateThreadInfo,
      probeDeleteSupport: async () => 'cli-unsupported',
      deleteSession: async (a) => (probeCalls.push(a.sessionId), { outcome: 'deleted' })
    })
    expect(await runDel([f1], [home], probed)).toMatchObject({
      deleted: 0,
      codexReconciliation: { skipped: 1, reasons: { 'cli-unsupported': 1 } }
    })
    expect(probeCalls).toEqual([])

    const calls: string[] = []
    const unsupported = createCodexRolloutStateReconciler({
      readStateThreadInfo,
      deleteSession: async (a) => (
        calls.push(a.sessionId),
        { outcome: 'failed', error: "error: unexpected argument '--force' found" }
      )
    })
    const kept = createCodexRolloutDeleteKeptCounts()
    expect(await runDel([f1, f2], [home], unsupported, { kept })).toEqual({
      deleted: 0,
      failed: 0,
      freedBytes: 0,
      codexReconciliation: { skipped: 2, failed: 0, reasons: { 'cli-unsupported': 2 } }
    })
    expect([calls.length, kept.codexReconciliationSkipped]).toEqual([1, 2])

    const timedCalls: string[] = []
    const timedOut = createCodexRolloutStateReconciler({
      readStateThreadInfo,
      deleteSession: async (a) => (
        timedCalls.push(a.sessionId),
        { outcome: 'failed', error: 'Session delete command timed out.' }
      )
    })
    expect(await runDel([f1, f2, f3], [home], timedOut)).toEqual({
      deleted: 0,
      failed: 3,
      freedBytes: 0,
      codexReconciliation: { skipped: 0, failed: 3, reasons: { 'cli-timeout': 3 } }
    })
    expect([timedCalls.length, [f1, f2, f3].every(fs.existsSync)]).toEqual([2, true])
  })

  it.skipIf(process.platform === 'win32')(
    'blocks protectedRoots symlink bypass, inspects all groups before CLI, and handles fallback/bad config',
    async () => {
      const [h1, h2, prot, store, acct, bad, linkHome] = [
        'h1',
        'h2',
        'prot',
        'store',
        'acct',
        'bad',
        'linkHome'
      ].map((n) => join(root, n))
      const protF = write(join(prot, ...DATED, named(uuid(33))))
      const h1F = write(join(h1, ...DATED, named(uuid(33))))
      const h2F = write(join(h2, ...DATED, named(uuid(33))))
      initDb(h1)
      initDb(h2, `INSERT INTO threads VALUES ('${uuid(33)}', '${protF.replace(/'/g, "''")}', '');`)
      const linkBypass = join(linkHome, ...DATED, named(uuid(33)))
      fs.mkdirSync(dirname(linkBypass), { recursive: true })
      fs.symlinkSync(protF, linkBypass)
      const bypassCli: string[] = []
      const bypassRec = createCodexRolloutStateReconciler({
        readStateThreadInfo,
        deleteSession: async (a) => (bypassCli.push(a.homePath), { outcome: 'deleted' })
      })
      const kept = createCodexRolloutDeleteKeptCounts()
      expect(
        await runDel([h1F], [h1, h2, linkHome], bypassRec, { protectedRoots: [prot], kept })
      ).toEqual({ deleted: 0, failed: 0, freedBytes: 0 })
      expect([
        bypassCli.length,
        kept.protectedRoot,
        fs.existsSync(h1F),
        fs.existsSync(h2F)
      ]).toEqual([0, 1, true, true])

      initDb(store)
      initDb(linkHome)
      fs.mkdirSync(acct, { recursive: true })
      fs.writeFileSync(join(acct, 'config.toml'), `sqlite_home = ${JSON.stringify(store)}\n`)
      const storeF = write(join(store, ...DATED, named(uuid(30))))
      const acctF = write(join(acct, ...DATED, named(uuid(30))))
      const linkF = join(linkHome, ...DATED, named(uuid(30)))
      fs.symlinkSync(acctF, linkF)
      const tried: string[] = []
      const rec = createCodexRolloutStateReconciler({
        readStateThreadInfo,
        deleteSession: async (a) => {
          tried.push(a.homePath)
          if (a.homePath === store) {
            fs.unlinkSync(storeF)
            return { outcome: 'failed', error: 'Error: failed to delete session' }
          }
          fs.unlinkSync(acctF)
          return { outcome: 'deleted' }
        }
      })
      expect(await runDel([storeF], [store, acct, linkHome], rec)).toEqual({
        deleted: 1,
        failed: 0,
        freedBytes: BODY.length * 2
      })
      expect([tried, [storeF, acctF, linkF].some(fs.existsSync)]).toEqual([[store, acct], false])

      fs.mkdirSync(join(bad, 'thread-writer-locks'), { recursive: true })
      fs.writeFileSync(join(bad, 'config.toml'), 'sqlite_home = """\n/bad\n"""\n')
      const badF = write(join(bad, ...DATED, named(uuid(31))))
      expect(await runDel([badF], [bad], rec)).toMatchObject({
        deleted: 0,
        failed: 1,
        codexReconciliation: { reasons: { 'state-db-unreadable': 1 } }
      })
      expect(fs.existsSync(badF)).toBe(true)
    }
  )
})
