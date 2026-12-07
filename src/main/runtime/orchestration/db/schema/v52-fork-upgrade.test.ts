import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { dropDerivedDeliverySchema } from './derived-delivery-test-fixture'
import { resolveOrchestrationMigrationStartVersion } from './orchestration-schema-version-skew'

// Main shipped v52 (progress) and v53 (brief); earlier sharing previews stamped v52/v53/v54 with acts_for/starter_person.
const SHAPES: Record<
  string,
  {
    version: number
    drop: readonly string[]
    dropCoordinator?: readonly string[]
    resumesAt: number
  }
> = {
  'main v52': {
    version: 52,
    drop: ['brief_fetched_at', 'brief_context', 'acts_for', 'starter_person'],
    dropCoordinator: ['starter_person'],
    resumesAt: 52
  },
  'sharing v52': {
    version: 52,
    drop: [
      'progress_note',
      'progress_updated_at',
      'brief_fetched_at',
      'brief_context',
      'starter_person'
    ],
    dropCoordinator: ['starter_person'],
    resumesAt: 51
  },
  v51: {
    version: 51,
    drop: [
      'progress_note',
      'progress_updated_at',
      'brief_fetched_at',
      'brief_context',
      'acts_for',
      'starter_person'
    ],
    dropCoordinator: ['starter_person'],
    resumesAt: 51
  },
  'main v53': {
    version: 53,
    drop: ['acts_for', 'starter_person'],
    dropCoordinator: ['starter_person'],
    resumesAt: 53
  },
  'sharing preview v53 (acts_for without brief_fetched_at)': {
    version: 53,
    drop: ['brief_fetched_at', 'brief_context', 'starter_person'],
    dropCoordinator: ['starter_person'],
    resumesAt: 52
  },
  'sharing preview v54 (acts_for + starter_person without brief_fetched_at)': {
    version: 54,
    drop: ['brief_fetched_at', 'brief_context'],
    resumesAt: 52
  },
  'current v55': {
    version: 55,
    drop: [],
    resumesAt: 55
  }
}

describe('opening a v51-v55 database from main or an earlier sharing build', () => {
  const directories: string[] = []
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  /** A live database: a real Run, a Dispatch with every v51+ value set, and two outstanding
   *  deliveries for one mailbox (a read-but-unacked batch beside a new one, allowed since v41). */
  function seed(): { path: string; dispatchId: string; runId: string } {
    const directory = mkdtempSync(join(tmpdir(), 'orca-v52-fork-'))
    directories.push(directory)
    const path = join(directory, 'orchestration.db')
    const db = new OrchestrationDb(path)
    const run = db.createRun({
      objective: 'live',
      coordinatorHandle: 'coord',
      coordinatorPaneKey: 'tab:11111111-1111-4111-8111-111111111111'
    })
    const task = db.createTask({ runId: run.id, spec: 'live task' })
    const dispatch = createRootDispatch(db, task.id, 'term_live')
    db.close()
    const raw = new Database(path)
    dropDerivedDeliverySchema(raw)
    raw
      .prepare(
        `UPDATE dispatch_contexts SET chat_lineage = 1, acts_for = '[{"person":"alice"}]',
          starter_person = 'acct-alice',
          progress_note = 'halfway', progress_updated_at = '2026-11-20 00:00:00',
          brief_fetched_at = '2026-12-01T00:00:00.000Z', brief_context = '{"v":1}' WHERE id = ?`
      )
      .run(dispatch.id)
    raw.exec(`
      INSERT INTO deliveries (id, run_id, mailbox_handle, consumer_generation, message_ids, status)
      VALUES ('read_batch', '${run.id}', 'run:${run.id}', 1, '["m1"]', 'outstanding'),
             ('new_batch', '${run.id}', 'run:${run.id}', 1, '["m2"]', 'outstanding');
    `)
    raw.close()
    return { path, dispatchId: dispatch.id, runId: run.id }
  }

  function shape(
    path: string,
    version: number,
    drop: readonly string[],
    dropCoordinator: readonly string[] = []
  ): void {
    const raw = new Database(path)
    dropDerivedDeliverySchema(raw)
    // Rebuilt on every open; the builds these shapes stand for had no trigger on the progress columns.
    raw.exec('DROP TRIGGER IF EXISTS trg_peer_run_dispatch_progress')
    for (const column of drop) {
      raw.exec(`ALTER TABLE dispatch_contexts DROP COLUMN ${column}`)
    }
    for (const column of dropCoordinator) {
      raw.exec(`ALTER TABLE coordinator_runs DROP COLUMN ${column}`)
    }
    raw.pragma(`user_version = ${version}`)
    raw.close()
  }

  it('initializes a fresh database at v55 with both main brief and sharing columns', () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-v55-fresh-'))
    directories.push(directory)
    const db = new OrchestrationDb(join(directory, 'orchestration.db'))
    try {
      expect(db.db.pragma('user_version', { simple: true })).toBe(56)
      expect(db.hasColumn('dispatch_contexts', 'brief_fetched_at')).toBe(true)
      expect(db.hasColumn('dispatch_contexts', 'brief_context')).toBe(true)
      expect(db.hasColumn('dispatch_contexts', 'acts_for')).toBe(true)
      expect(db.hasColumn('dispatch_contexts', 'starter_person')).toBe(true)
      expect(db.hasColumn('coordinator_runs', 'starter_person')).toBe(true)
      expect(db.hasColumn('remote_dispatch_attachments', 'readonly')).toBe(true)
      expect(db.hasColumn('remote_dispatch_attachments', 'readonly_baseline')).toBe(true)
      expect(db.hasColumn('remote_dispatch_attachments', 'settled_at')).toBe(true)
    } finally {
      db.close()
    }
  })

  for (const [name, { version, drop, dropCoordinator, resumesAt }] of Object.entries(SHAPES)) {
    it(`adds only what a ${name} database lacks and keeps its rows`, () => {
      const { path, dispatchId, runId } = seed()
      shape(path, version, drop, dropCoordinator)
      const raw = new Database(path)
      expect(resolveOrchestrationMigrationStartVersion(raw, version, 55)).toBe(resumesAt)
      raw.close()

      const db = new OrchestrationDb(path)
      try {
        expect(db.db.pragma('user_version', { simple: true })).toBe(56)
        expect(db.hasColumn('coordinator_runs', 'starter_person')).toBe(true)
        expect(db.hasColumn('remote_dispatch_attachments', 'readonly')).toBe(true)
        expect(db.hasColumn('remote_dispatch_attachments', 'readonly_baseline')).toBe(true)
        expect(db.hasColumn('remote_dispatch_attachments', 'settled_at')).toBe(true)
        const row = db.getDispatchContextById(dispatchId)!
        const kept = (column: string, value: unknown): unknown =>
          drop.includes(column) ? null : value
        expect(row).toMatchObject({
          id: dispatchId,
          assignee_handle: 'term_live',
          chat_lineage: 1,
          acts_for: kept('acts_for', '[{"person":"alice"}]'),
          starter_person: kept('starter_person', 'acct-alice'),
          progress_note: kept('progress_note', 'halfway'),
          progress_updated_at: kept('progress_updated_at', '2026-11-20 00:00:00'),
          brief_fetched_at: kept('brief_fetched_at', '2026-12-01T00:00:00.000Z'),
          brief_context: kept('brief_context', '{"v":1}')
        })
        expect(
          db.db.prepare('SELECT id, status FROM deliveries WHERE run_id = ? ORDER BY id').all(runId)
        ).toEqual([
          { id: 'new_batch', status: 'outstanding' },
          { id: 'read_batch', status: 'outstanding' }
        ])
      } finally {
        db.close()
      }
    })
  }

  it('lets origin/main OrchestrationDb open, create, and read dispatches on a DB stamped by this branch', () => {
    const { path, dispatchId } = seed()
    const repoRoot = resolve(import.meta.dirname, '../../../../../..')

    let hasOriginMain = false
    try {
      execFileSync('git', ['rev-parse', '--verify', 'origin/main'], {
        cwd: repoRoot,
        stdio: 'ignore'
      })
      hasOriginMain = true
    } catch {
      hasOriginMain = false
    }
    if (!hasOriginMain) {
      const raw = new Database(path)
      try {
        const columns = raw
          .prepare("SELECT name FROM pragma_table_info('dispatch_contexts')")
          .all()
          .map((row) =>
            typeof row === 'object' && row !== null && 'name' in row ? String(row.name) : ''
          )
        expect(columns).toContain('brief_fetched_at')
        expect(columns).toContain('brief_context')
      } finally {
        raw.close()
      }
      return
    }

    const checkoutDir = mkdtempSync(join(tmpdir(), 'orca-main-db-downgrade-'))
    directories.push(checkoutDir)
    const mainDir = join(checkoutDir, 'main')
    const tarPath = join(checkoutDir, 'main.tar')
    mkdirSync(mainDir, { recursive: true })
    execFileSync(
      'git',
      [
        'archive',
        '--format=tar',
        '-o',
        tarPath,
        'origin/main',
        '--',
        'src/main',
        'src/shared',
        'package.json',
        'tsconfig.json'
      ],
      { cwd: repoRoot }
    )
    execFileSync('tar', ['-xf', tarPath, '-C', mainDir])
    symlinkSync(join(repoRoot, 'node_modules'), join(mainDir, 'node_modules'), 'junction')
    symlinkSync(join(repoRoot, 'packages'), join(mainDir, 'packages'), 'junction')

    const probePath = join(mainDir, 'downgrade-probe.ts')
    writeFileSync(
      probePath,
      [
        'import { OrchestrationDb } from "./src/main/runtime/orchestration/db/orchestration-db"',
        `const db = new OrchestrationDb(${JSON.stringify(path)})`,
        'try {',
        `  const seeded = db.getDispatchContextById(${JSON.stringify(dispatchId)})`,
        `  if (!seeded || seeded.id !== ${JSON.stringify(dispatchId)}) throw new Error("seeded dispatch unreadable")`,
        '  const run = db.createRun({ objective: "downgrade", coordinatorHandle: "coord", coordinatorPaneKey: "tab:22222222-2222-4222-8222-222222222222" })',
        '  const task = db.createTask({ runId: run.id, spec: "downgrade task" })',
        '  const created = db.createDispatchContext({ taskId: task.id, assigneeHandle: "term_main", creator: { kind: "system" } })',
        '  const loaded = db.getDispatchContextById(created.id)',
        '  if (!loaded || loaded.id !== created.id || loaded.assignee_handle !== "term_main") throw new Error("created dispatch unreadable")',
        '  db.recordDispatchBriefFetched(created.id)',
        '  db.recordDispatchBriefContext(created.id, { extraSpec: "brief-ctx" })',
        '  const updated = db.getDispatchContextById(created.id)',
        '  if (!updated?.brief_fetched_at || !updated.brief_context?.includes("brief-ctx")) throw new Error("brief update unreadable")',
        '} finally {',
        '  db.close()',
        '}'
      ].join('\n')
    )

    execFileSync(process.execPath, [join(repoRoot, 'node_modules/tsx/dist/cli.mjs'), probePath], {
      cwd: mainDir,
      stdio: 'pipe'
    })
  })
})
