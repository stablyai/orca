import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { Repo } from '../../../shared/repository/repo-types'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { BotItemsStore } from '../../bots/bot-items-store'
import { readActiveBotItemCleanupHolds } from '../../bots/bot-items-cleanup-holds-read'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { scanWorkspaceCleanup } from '../../ipc/workspace-cleanup/workspace-cleanup-scan'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { listWorkerCreatedWorktrees } from '../../runtime/orchestration/db/worker-dispatch/worker-created-worktrees'

installRealWorkerThreadChildProcesses()

const NOW = 1_800_000_000_000
const OLD_ACTIVITY = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

describe('bot worktree cleanup removal-recheck O(1) bounds', () => {
  it('caches active bot-item file-link containment in-worker across 75 and 750 rechecks with 10k links and invalidates on writes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-file-hold-perf-'))
    const dbPath = join(dir, 'bot-items.sqlite')
    const store = BotItemsStore.open(dbPath)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    const db = (store as unknown as { db: Database }).db
    cleanups.push(() => {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    })

    // Seed 10,000 unrelated active file links plus 1 link inside a held worktree.
    db.exec('BEGIN')
    db.prepare(
      `INSERT INTO items (uid, owner_bot_id, number, chat_id, source, title, description, done_means, status, version, last_event_id, created_at, updated_at, last_activity_at, others_last_event_id)
       VALUES ('item-bulk', 'bot-1', 1, 'chat-1', '{"kind":"home","title":"Home Chat"}', 'Bulk', '', '', 'working', 1, 1, 1, 1, 1, 0)`
    ).run()
    const insertLink = db.prepare(
      `INSERT INTO active_item_links (item_uid, kind, ref) VALUES ('item-bulk', 'file', ?)`
    )
    for (let i = 0; i < 10_000; i++) {
      insertLink.run(`/unrelated/project-${i % 100}/dir/file-${i}.ts`)
    }
    insertLink.run('/worktrees/wt-held/src/app.ts')
    db.exec('COMMIT')

    let fileTableScans = 0
    const wrappedFileStmts = new WeakSet<object>()
    const origPrepare = db.prepare.bind(db)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    const prepareSpy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      const stmt = origPrepare(sql)
      if (
        sql.includes("FROM active_item_links WHERE kind = 'file'") &&
        !wrappedFileStmts.has(stmt)
      ) {
        wrappedFileStmts.add(stmt)
        const origAll = stmt.all.bind(stmt)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
        stmt.all = ((...args: Parameters<typeof origAll>) => {
          fileTableScans++
          return origAll(...args)
        }) as typeof stmt.all
      }
      return stmt
    }) as typeof db.prepare)

    try {
      const runRechecks = (count: number) => {
        let returnedFileRefs = 0
        let heldCount = 0
        for (let i = 0; i < count; i++) {
          const path = i === 0 ? '/worktrees/wt-held' : `/worktrees/wt-clean-${i}`
          const res = readActiveBotItemCleanupHolds(db, {
            dispatches: [],
            prs: [],
            automations: [],
            worktreePaths: [path]
          })
          expect(res.verified).toBe(true)
          returnedFileRefs += res.files.length
          heldCount += res.heldWorktreePaths.length
        }
        return { returnedFileRefs, heldCount }
      }

      const n75 = runRechecks(75)
      expect(n75).toEqual({ returnedFileRefs: 0, heldCount: 1 })
      expect(fileTableScans).toBe(1)

      const n750 = runRechecks(750)
      expect(n750).toEqual({ returnedFileRefs: 0, heldCount: 1 })
      // Still 1 total scan across 75 + 750 rechecks: O(1) index builds, 0 unrelated paths returned.
      expect(fileTableScans).toBe(1)

      // Interleaved unrelated bot-item writes (title edits) must NOT invalidate the warmed file-hold index.
      const updateTitle = db.prepare(`UPDATE items SET title = ? WHERE uid = 'item-bulk'`)
      for (let i = 0; i < 75; i++) {
        updateTitle.run(`Bulk edited ${i}`)
        const res = readActiveBotItemCleanupHolds(db, {
          dispatches: [],
          prs: [],
          automations: [],
          worktreePaths: [i === 0 ? '/worktrees/wt-held' : `/worktrees/wt-clean-${i}`]
        })
        expect(res.verified).toBe(true)
        expect(res.heldWorktreePaths).toEqual(i === 0 ? ['/worktrees/wt-held'] : [])
      }
      expect(fileTableScans).toBe(1)

      // Mutating active_item_links on this connection immediately invalidates and holds the new path.
      db.prepare(
        `INSERT INTO active_item_links (item_uid, kind, ref) VALUES ('item-bulk', 'file', ?)`
      ).run('/worktrees/wt-new/index.ts')
      const afterInsert = readActiveBotItemCleanupHolds(db, {
        dispatches: [],
        prs: [],
        automations: [],
        worktreePaths: ['/worktrees/wt-new']
      })
      expect(afterInsert.heldWorktreePaths).toEqual(['/worktrees/wt-new'])
      expect(fileTableScans).toBe(2)

      // Cross-connection file-link insert via item_links trigger must also invalidate immediately.
      const peerDb = new Database(dbPath)
      cleanups.push(() => peerDb.close())
      peerDb
        .prepare(
          `INSERT INTO item_links (item_uid, kind, ref, added_event) VALUES ('item-bulk', 'file', ?, 2)`
        )
        .run('/worktrees/wt-peer/app.ts')
      const afterPeerInsert = readActiveBotItemCleanupHolds(db, {
        dispatches: [],
        prs: [],
        automations: [],
        worktreePaths: ['/worktrees/wt-peer']
      })
      expect(afterPeerInsert.heldWorktreePaths).toEqual(['/worktrees/wt-peer'])
      expect(fileTableScans).toBe(3)

      // Deleting that active file link immediately invalidates and releases the path.
      db.prepare(
        `DELETE FROM active_item_links WHERE item_uid = 'item-bulk' AND kind = 'file' AND ref = ?`
      ).run('/worktrees/wt-new/index.ts')
      const afterDelete = readActiveBotItemCleanupHolds(db, {
        dispatches: [],
        prs: [],
        automations: [],
        worktreePaths: ['/worktrees/wt-new']
      })
      expect(afterDelete.heldWorktreePaths).toEqual([])
      expect(fileTableScans).toBe(4)
    } finally {
      prepareSpy.mockRestore()
    }
  })

  it('scopes listWorkerCreatedWorktrees and real scanWorkspaceCleanup to indexed seeks across N=1k and 10N=10k unrelated orchestration rows', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-scoped-worker-scan-')))
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))
    const repoPath = join(root, 'repo')
    const worktreePath = join(root, 'wt-target')
    const gitEnv: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
    delete gitEnv.GIT_DIR
    delete gitEnv.GIT_WORK_TREE
    delete gitEnv.GIT_INDEX_FILE
    delete gitEnv.GIT_COMMON_DIR
    delete gitEnv.GIT_OBJECT_DIRECTORY
    delete gitEnv.GIT_ALTERNATE_OBJECT_DIRECTORIES
    execFileSync('git', ['init', '-b', 'main', repoPath], { env: gitEnv })
    writeFileSync(join(repoPath, 'README.md'), 'init\n')
    execFileSync('git', ['add', 'README.md'], { cwd: repoPath, env: gitEnv })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoPath, env: gitEnv })
    execFileSync('git', ['worktree', 'add', '-b', 'bot/target', worktreePath, 'main'], {
      cwd: repoPath,
      env: gitEnv
    })
    const listedTarget = (await listWorktreesStrict(repoPath)).find(
      (worktree) => !worktree.isMainWorktree
    )
    expect(listedTarget).toBeDefined()
    const repo: Repo = {
      id: 'repo-1',
      path: repoPath,
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const targetWorktreeId = `${repo.id}::${listedTarget!.path}`
    const targetEffects = JSON.stringify([
      { kind: 'worktree', id: targetWorktreeId, action: 'created_child' }
    ])

    const runAtScale = async (unrelatedCount: number) => {
      const db = new OrchestrationDb(':memory:')
      cleanups.push(() => db.close())
      db.db.exec('BEGIN')
      const insertDispatch = db.db.prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle, effects)
         VALUES (?, 'stopped', ?, ?, ?)`
      )
      const insertTerminal = db.db.prepare(
        `INSERT INTO worker_terminal_resources
          (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, release_state, ownership_state, created_at)
         VALUES (?, ?, ?, ?, ?, 'released', 'released', '2026-10-01 00:00:00')`
      )
      for (let i = 0; i < unrelatedCount; i++) {
        const wtId = `repo-1::/tmp/unrelated-wt-${i}`
        const dId = `disp-unrelated-${i}`
        const handle = `term-unrelated-${i}`
        insertDispatch.run(
          dId,
          wtId,
          handle,
          JSON.stringify([{ kind: 'worktree', id: wtId, action: 'created_child' }])
        )
        insertTerminal.run(`res-unrelated-${i}`, dId, dId, wtId, handle)
      }
      insertDispatch.run('disp-target', targetWorktreeId, 'term-target', targetEffects)
      insertTerminal.run(
        'res-target',
        'disp-target',
        'disp-target',
        targetWorktreeId,
        'term-target'
      )
      db.db.exec('COMMIT')

      // Count actual rows materialized and verify EXPLAIN QUERY PLAN on every SELECT executed by
      // real scanWorkspaceCleanup and listWorkerCreatedWorktrees (indexed SEARCH, zero table/alias SCANs).
      let rowsReadDuringScan = 0
      const executedPlans: string[][] = []
      const wrappedStmts = new WeakSet<object>()
      const origPrepare = db.db.prepare.bind(db.db)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      const spy = vi.spyOn(db.db, 'prepare').mockImplementation(((sql: string) => {
        const stmt = origPrepare(sql)
        if (!wrappedStmts.has(stmt)) {
          wrappedStmts.add(stmt)
          const origAll = stmt.all.bind(stmt)
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
          stmt.all = ((...args: Parameters<typeof origAll>) => {
            // The reader client's one-time PRAGMA database_list is not a row read.
            if (!/^\s*SELECT\b/i.test(sql)) {
              return origAll(...args)
            }
            const details = origPrepare(`EXPLAIN QUERY PLAN ${sql}`)
              .all(...args)
              .map((row) => String(row.detail))
            executedPlans.push(details)
            const rows = origAll(...args)
            rowsReadDuringScan += rows.length
            return rows
          }) as typeof stmt.all
        }
        return stmt
      }) as typeof db.db.prepare)

      try {
        const store = partialRuntimeStore({
          getRepos: () => [repo],
          getGitHubCache: () => ({ pr: {}, issue: {} }),
          getWorktreeMeta: (id) =>
            id === targetWorktreeId
              ? {
                  displayName: 'wt-target',
                  comment: '',
                  linkedIssue: null,
                  linkedPR: null,
                  linkedLinearIssue: null,
                  isArchived: false,
                  isUnread: false,
                  isPinned: false,
                  sortOrder: 0,
                  createdAt: Date.parse('2026-10-01T00:00:00Z'),
                  lastActivityAt: OLD_ACTIVITY
                }
              : undefined
        })
        const scanResult = await scanWorkspaceCleanup(
          store,
          { worktreeIds: [targetWorktreeId], refreshActivity: false },
          { getOrchestrationDb: () => db }
        )
        expect(scanResult.candidates).toHaveLength(1)
        expect(scanResult.candidates[0]!.reasons).toContain('orchestration-worker')

        const rowsForOneScan = rowsReadDuringScan
        expect(executedPlans.length).toBeGreaterThanOrEqual(2)
        for (const plan of executedPlans) {
          for (const line of plan) {
            expect(line).not.toMatch(
              /\bSCAN (worker_dispatches|remote_dispatch_attachments|worker_terminal_resources|w|r|t)\b/
            )
          }
          expect(
            plan.some((line) =>
              /\bSEARCH (worker_dispatches|remote_dispatch_attachments|worker_terminal_resources|w|r|t)\b/.test(
                line
              )
            )
          ).toBe(true)
        }
        rowsReadDuringScan = 0
        for (let i = 0; i < 75; i++) {
          const found = listWorkerCreatedWorktrees(db, [targetWorktreeId])
          expect(found.get(targetWorktreeId)?.released).toBe(true)
        }
        return { rowsForOneScan, rowsFor75Rechecks: rowsReadDuringScan }
      } finally {
        spy.mockRestore()
      }
    }

    const n1k = await runAtScale(1_000)
    const n10k = await runAtScale(10_000)
    // Exact constant row counts across 10x unrelated history growth (never 1k or 10k).
    expect(n1k.rowsForOneScan).toBe(2)
    expect(n10k.rowsForOneScan).toBe(2)
    expect(n1k.rowsFor75Rechecks).toBe(150)
    expect(n10k.rowsFor75Rechecks).toBe(150)
  })
})
