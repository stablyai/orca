import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { BotItemsStore } from '../../bots/bot-items-store'
import { readActiveBotItemCleanupHolds } from '../../bots/bot-items-cleanup-holds-read'
import {
  createHostPRCache,
  HOST_PR_BACKFILL_TTL_MS
} from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { scanWorkspaceCleanup } from '../../ipc/workspace-cleanup/workspace-cleanup-scan'
import type { WorkspaceCleanupBotHoldsRuntime } from '../../ipc/workspace-cleanup/workspace-cleanup-scan-bot-holds'
import type * as WorktreeListingModule from '../../ipc/workspace-cleanup/workspace-cleanup-worktree-listing'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { listWorkerCreatedWorktrees } from '../../runtime/orchestration/db/worker-dispatch/worker-created-worktrees'
import type { RepoWorktreeRowDeps } from '../../runtime/workspaces/catalog/repo-worktree-row-resolution'
import {
  createScopedWorktreeReads,
  resolveScopedWorktreeIdRow
} from '../../runtime/workspaces/catalog/scoped-worktree-row-resolution'
import type * as WslAccessGateModule from '../../wsl/filesystem/wsl-unc-access-gate'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'

let blockedWslPathPredicate: ((path: string) => boolean) | null = null
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof WslAccessGateModule>()
  return {
    ...actual,
    wslDistroForPath: (path: string, wslDistro?: string | null) =>
      blockedWslPathPredicate?.(path) ? 'Ubuntu' : actual.wslDistroForPath(path, wslDistro),
    blockedWslDistroForPath: async (
      path: string,
      wslDistro?: string | null,
      options?: Parameters<(typeof WslAccessGateModule)['blockedWslDistroForPath']>[2]
    ) =>
      blockedWslPathPredicate?.(path)
        ? { distro: 'Ubuntu', state: 'stopped' as const }
        : actual.blockedWslDistroForPath(path, wslDistro, options),
    wslGitDistroForPath: (path: string) =>
      blockedWslPathPredicate?.(path) ? 'Ubuntu' : actual.wslGitDistroForPath(path),
    blockedWslGitForPath: async (
      path: string,
      options?: Parameters<(typeof WslAccessGateModule)['blockedWslGitForPath']>[1]
    ) =>
      blockedWslPathPredicate?.(path)
        ? { distro: 'Ubuntu', state: 'stopped' as const }
        : actual.blockedWslGitForPath(path, options)
  }
})

let discoverWorkspaceCleanupRepoGate: ((repoId: string) => Promise<void> | undefined) | null = null
vi.mock(
  '../../ipc/workspace-cleanup/workspace-cleanup-worktree-listing',
  async (importOriginal) => {
    const actual = await importOriginal<typeof WorktreeListingModule>()
    return {
      ...actual,
      discoverWorkspaceCleanupRepo: async (
        ...args: Parameters<(typeof WorktreeListingModule)['discoverWorkspaceCleanupRepo']>
      ) => {
        await discoverWorkspaceCleanupRepoGate?.(args[0].repo.id)
        return actual.discoverWorkspaceCleanupRepo(...args)
      }
    }
  }
)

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
          getProjects: () => [],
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

  // Guards STA-25017 (regression from #61202): fast repos stream annotated rows before slow siblings finish listing.
  it('streams annotated fast-repo rows before a blocked sibling repo finishes listing', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-stream-barrier-')))
    const db = new OrchestrationDb(':memory:')
    const items = BotItemsStore.open(':memory:')
    cleanups.push(() => {
      vi.useRealTimers()
      discoverWorkspaceCleanupRepoGate = null
      db.close()
      items.dispose()
      rmSync(root, { recursive: true, force: true })
    })

    const fastPath = join(root, 'fast')
    const slowPath = join(root, 'slow')
    const fastRepo: Repo = {
      id: 'repo-fast',
      path: fastPath,
      displayName: 'fast',
      badgeColor: '',
      addedAt: 0,
      kind: 'folder'
    }
    const slowRepo: Repo = {
      id: 'repo-slow',
      path: slowPath,
      displayName: 'slow',
      badgeColor: '',
      addedAt: 0,
      kind: 'folder'
    }
    const fastWtId = `${fastRepo.id}::${fastPath}`
    const ts = new Date(OLD_ACTIVITY).toISOString().replace('T', ' ').slice(0, 19)
    db.db.exec(
      `INSERT INTO runs(id,objective) VALUES('run-1','b');
       INSERT INTO dispatch_contexts(id,run_id,task_id,assignee_handle,status,origin_ref)
         VALUES('d1','run-1','t1','worker:d1','dispatched','bot-item:i1');`
    )
    db.db
      .prepare(
        `INSERT INTO worker_dispatches(dispatch_id,state,worktree_id,agent_terminal_handle,effects)
         VALUES('d1','ready',?,'worker:d1',?)`
      )
      .run(fastWtId, JSON.stringify([{ kind: 'worktree', id: fastWtId, action: 'created_child' }]))
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources(id,origin_dispatch_id,owner_dispatch_id,worktree_id,terminal_handle,ownership_state,release_state,created_at)
         VALUES('res-1','d1','d1',?,'worker:d1','owned','retained',?)`
      )
      .run(fastWtId, ts)

    const listRunsSpy = vi.fn(() => [])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies lastActivityAt so folder scan needs no fs.stat.
    const fastMeta = { lastActivityAt: Date.now() } as unknown as WorktreeMeta
    const store = partialRuntimeStore({
      getRepos: () => [slowRepo, fastRepo],
      getSettings: () => ({ workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() }),
      getGitHubCache: () => ({ pr: {}, issue: {} }),
      getAllWorktreeMeta: () => ({ [fastWtId]: fastMeta }),
      getWorktreeMeta: (id) => (id === fastWtId ? fastMeta : undefined),
      listAutomations: () => [],
      listAutomationRuns: listRunsSpy
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual bot-hold scan calls only existingStore -> activeCleanupHolds.
    const botItems = {
      existingStore: async () => ({
        activeCleanupHolds: async (q: Parameters<BotItemsStore['activeCleanupHolds']>[0]) =>
          items.activeCleanupHolds(q)
      })
    } as unknown as NonNullable<WorkspaceCleanupBotHoldsRuntime['botItems']>

    let releaseSlow!: () => void
    let slowReleased = false
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = () => {
        slowReleased = true
        resolve()
      }
    })
    discoverWorkspaceCleanupRepoGate = (repoId) => (repoId === slowRepo.id ? slowGate : undefined)

    let fastStreamedBeforeSlowFinished = false
    let streamedBlockers: string[] = []
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const scanPromise = scanWorkspaceCleanup(
        store,
        { includeAllWorkspaces: true, scanId: 'stream-test' },
        {
          getOrchestrationDb: () => db,
          botHoldsRuntime: { botItems, readStoreInstallationId: async () => 'i1' },
          onProgress: (ev) => {
            const match = ev.candidates.find((c) => c.worktreeId === fastWtId)
            if (match && !slowReleased) {
              fastStreamedBeforeSlowFinished = true
              streamedBlockers = [...match.blockers]
              releaseSlow()
            }
          }
        }
      )
      for (let tick = 0; tick < 5 && !fastStreamedBeforeSlowFinished; tick += 1) {
        await vi.advanceTimersByTimeAsync(100)
      }
      releaseSlow()
      await scanPromise
    } finally {
      releaseSlow()
      vi.useRealTimers()
    }

    expect(fastStreamedBeforeSlowFinished).toBe(true)
    expect(streamedBlockers).toContain('bot-work-active')
    expect(listRunsSpy).not.toHaveBeenCalled()
  })

  // Guards STA-25018 (regression from #61200): cap stale closed-PR backfill before catalog resolution, avoid second inventory, keep owner lookup O(R).
  it('caps stale closed-PR bot backfill before catalog resolution, avoids second full inventory, and builds scoped repo-owner lookup once per batch', async () => {
    cleanups.push(() => {
      blockedWslPathPredicate = null
    })
    const REPO_COUNT = 60
    const repos: Repo[] = Array.from({ length: REPO_COUNT }, (_, i) => ({
      id: `repo-${i}`,
      path: `/tmp/r-${i}`,
      displayName: `r-${i}`,
      badgeColor: '',
      addedAt: 0
    }))
    const summaries: RuntimeWorktreePsSummary[] = []
    const prEntries: Record<string, { data: PRInfo | null; fetchedAt: number }> = {}
    const metaById = new Map<string, WorktreeMeta>()
    for (let i = 0; i < REPO_COUNT; i++) {
      const repo = repos[i]!
      const wtId = `${repo.id}::/tmp/wt-${i}`
      const branch = `bot/closed-${i}`
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies summary fields read by collectWorkspaceCleanupWorkspaces.
      summaries.push({
        workspaceKind: 'git',
        worktreeId: wtId,
        repoId: repo.id,
        path: `/tmp/wt-${i}`,
        displayName: `wt-${i}`,
        branch: `refs/heads/${branch}`,
        isMainWorktree: false,
        isPinned: false,
        isActive: false,
        isArchived: false,
        createdAt: OLD_ACTIVITY,
        lastActivityAt: OLD_ACTIVITY,
        unverifiableTerminalCount: 0,
        agents: []
      } as unknown as RuntimeWorktreePsSummary)
      // Reverse fetchedAt order so oldest-first selection must pick highest indices first.
      prEntries[`${repo.id}::${branch}`] = {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies PR fields read by backfill/holds.
        data: {
          number: 100 + i,
          state: 'closed',
          url: `https://github.com/o/r-${i}/pull/${100 + i}`,
          title: `PR ${i}`,
          checksStatus: 'success',
          updatedAt: ''
        } as PRInfo,
        fetchedAt: (REPO_COUNT - i) * 1_000
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies botOwner and linkedPR.
      metaById.set(wtId, {
        linkedPR: null,
        botOwner: { botId: 'b1', how: 'created', installationId: 'i1' }
      } as unknown as WorktreeMeta)
    }

    let cache = { pr: { ...prEntries }, issue: {} }
    let now = NOW
    const resolvedIdBatches: (readonly string[] | undefined)[] = []
    const readPR = vi.fn(async (repo: Repo, branch: string, prNum: number) => {
      hostPRCache.record(repo, branch, {
        kind: 'found',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies PR fields read by cache recording.
        pr: {
          number: prNum,
          state: 'closed',
          url: `https://github.com/o/${repo.displayName}/pull/${prNum}`,
          title: 'PR',
          checksStatus: 'success',
          updatedAt: ''
        } as PRInfo,
        fetchedAt: now
      })
    })
    const hostPRCache = createHostPRCache({
      store: {
        getGitHubCache: () => cache,
        setGitHubCache: (next) => {
          cache = next
        }
      },
      listWorktrees: async (worktreeIds) => {
        resolvedIdBatches.push(worktreeIds)
        const idSet = new Set(worktreeIds ?? [])
        return {
          repos: repos.filter((r) =>
            summaries.some((s) => s.repoId === r.id && idSet.has(s.worktreeId))
          ),
          worktrees: summaries
            .filter((s) => idSet.has(s.worktreeId))
            .map((s) => ({
              id: s.worktreeId,
              repoId: s.repoId,
              branch: s.branch,
              head: 'a'.repeat(40),
              linkedPR: null,
              isMainWorktree: false
            }))
        }
      },
      readPR,
      now: () => now
    })

    const getWorktreePs = vi.fn(
      async (_limit: number, _a: boolean, _b: boolean, scopedWorktreeId?: string) => ({
        truncated: false,
        worktrees: scopedWorktreeId
          ? summaries.filter((s) => s.worktreeId === scopedWorktreeId)
          : summaries
      })
    )
    const getExistingOrchestrationDb = vi.fn(() => null)
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => repos,
      getGitHubCache: () => cache,
      setGitHubCache: (next) => {
        cache = next
      },
      getWorktreeMeta: (id) => metaById.get(id),
      listAutomations: () => [],
      listAutomationRuns: () => []
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies runtime methods invoked by collectWorkspaceCleanupWorkspaces.
    const runtime = {
      hostPRCache,
      getWorktreePs,
      getExistingOrchestrationDb,
      readStoreInstallationId: async () => 'i1',
      listConnectedClientSessions: () => [],
      getConnectedPairedServers: () => []
    } as unknown as OrcaRuntimeService

    const rules = {
      ...getDefaultWorkspaceCleanupRules(),
      inactive: { enabled: true, afterDays: 30, action: 'delete' as const }
    }
    await collectWorkspaceCleanupWorkspaces({
      store,
      runtime,
      globalRules: rules,
      now,
      reviewNow: () => now,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })

    // First batch is capped to 16 BEFORE listHostPRCacheWorktrees and picks the 16 oldest (indices 59..44).
    const botClosedBatch = resolvedIdBatches.at(-1)
    expect(botClosedBatch).toHaveLength(16)
    expect(botClosedBatch?.[0]).toBe('repo-59::/tmp/wt-59')
    expect(botClosedBatch?.[15]).toBe('repo-44::/tmp/wt-44')
    // Single full inventory and single pre-git orchestration snapshot on the full pass.
    expect(getWorktreePs).toHaveBeenCalledTimes(1)
    expect(getExistingOrchestrationDb).toHaveBeenCalledTimes(1)

    // A second pass within TTL skips the 16 already-verified PRs and rotates to the next oldest 16 (43..28).
    await collectWorkspaceCleanupWorkspaces({
      store,
      runtime,
      globalRules: rules,
      now: now + 1_000,
      reviewNow: () => now + 1_000,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    const secondBatch = resolvedIdBatches.at(-1)
    expect(secondBatch).toHaveLength(16)
    expect(secondBatch?.[0]).toBe('repo-43::/tmp/wt-43')
    expect(secondBatch?.[15]).toBe('repo-28::/tmp/wt-28')

    // After TTL expires, the oldest untouched batch (27..12) still rotates ahead of recently verified 59..28.
    now += HOST_PR_BACKFILL_TTL_MS + 10_000
    await collectWorkspaceCleanupWorkspaces({
      store,
      runtime,
      globalRules: rules,
      now,
      reviewNow: () => now,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    const thirdBatch = resolvedIdBatches.at(-1)
    expect(thirdBatch).toHaveLength(16)
    expect(thirdBatch?.[0]).toBe('repo-27::/tmp/wt-27')
    expect(thirdBatch?.[15]).toBe('repo-12::/tmp/wt-12')

    // 16 oldest stale closed-PR repos in a stopped WSL distro must not starve the 17th non-WSL repo.
    now += HOST_PR_BACKFILL_TTL_MS + 10_000
    const blockedWslPaths = new Set(repos.slice(0, 12).map((r) => r.path))
    // Add 4 older blocked WSL repos (so 16 total blocked) ahead of repo-59; repo-59 must still be admitted.
    for (const r of repos.slice(44, 48)) {
      blockedWslPaths.add(r.path)
    }
    blockedWslPathPredicate = (p) => blockedWslPaths.has(p)
    await collectWorkspaceCleanupWorkspaces({
      store,
      runtime,
      globalRules: rules,
      now,
      reviewNow: () => now,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    blockedWslPathPredicate = null
    const wslBatch = resolvedIdBatches.at(-1) ?? []
    expect(wslBatch).toHaveLength(16)
    expect(
      wslBatch.some((id) => blockedWslPaths.has(`/tmp/r-${id.slice(5, id.indexOf('::'))}`))
    ).toBe(false)

    // An in-flight PR read must still be admitted so an overlapping recheck joins it instead of skipping.
    now += HOST_PR_BACKFILL_TTL_MS + 10_000
    let markReadStarted!: () => void
    const readStarted = new Promise<void>((resolve) => {
      markReadStarted = resolve
    })
    let releaseInFlight!: () => void
    const inFlightGate = new Promise<void>((resolve) => {
      releaseInFlight = resolve
    })
    const targetId = 'repo-0::/tmp/wt-0'
    let joinedInFlight = false
    readPR.mockImplementationOnce(async (repo: Repo, branch: string, prNum: number) => {
      markReadStarted()
      await inFlightGate
      hostPRCache.record(repo, branch, {
        kind: 'found',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies PR fields read by cache recording.
        pr: {
          number: prNum,
          state: 'closed',
          url: `https://github.com/o/${repo.displayName}/pull/${prNum}`,
          title: 'PR',
          checksStatus: 'success',
          updatedAt: ''
        } as PRInfo,
        fetchedAt: now
      })
    })
    const firstFlight = hostPRCache.backfill({
      wait: true,
      worktreeIds: [targetId],
      includeClosedUnlinked: true
    })
    await readStarted
    const batchesBeforeOverlap = resolvedIdBatches.length
    const readsBeforeOverlap = readPR.mock.calls.length
    const overlapping = collectWorkspaceCleanupWorkspaces({
      store,
      runtime,
      globalRules: getDefaultWorkspaceCleanupRules(),
      worktreeId: targetId,
      now,
      reviewNow: () => now,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    }).then((ws) => {
      joinedInFlight = true
      return ws
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(resolvedIdBatches).toHaveLength(batchesBeforeOverlap + 1)
    expect(resolvedIdBatches.at(-1)).toEqual([targetId])
    expect(joinedInFlight).toBe(false)
    releaseInFlight()
    await Promise.all([firstFlight, overlapping])
    expect(joinedInFlight).toBe(true)
    expect(readPR.mock.calls).toHaveLength(readsBeforeOverlap)

    // Scoped batch resolution must read store.getRepos() ONCE per batch (O(R)), never O(K * R).
    let getReposCalls = 0
    const scopedStore = {
      getRepos: () => {
        getReposCalls += 1
        return repos
      },
      getRepo: (id: string) => repos.find((r) => r.id === id),
      getProjects: () => [],
      getSettings: () => ({}),
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeMetaForHost: () => ({}),
      getWorktreeMeta: () => undefined,
      getWorktreeMetaForHost: () => undefined,
      setWorktreeMeta: (_t: unknown, m: WorktreeMeta) => m,
      getAllWorktreeLineage: () => ({}),
      getAllWorkspaceLineage: () => ({}),
      removeWorktreeLineage: () => {}
    }
    const deps = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolver reads only the accessors above.
      store: scopedStore as unknown as RepoWorktreeRowDeps['store'],
      scanRepo: async (r: Repo) => ({
        ok: true as const,
        worktrees: [
          {
            path: `/tmp/wt-${r.id.slice(5)}`,
            head: 'a'.repeat(40),
            branch: 'b',
            isBare: false,
            isMainWorktree: false
          }
        ]
      }),
      listFolderWorkspaces: () => []
    } satisfies RepoWorktreeRowDeps
    const reads = createScopedWorktreeReads()
    const batchIds = repos.slice(0, 16).map((r, i) => `${r.id}::/tmp/wt-${i}`)
    const resolved = await Promise.all(
      batchIds.map((id) => resolveScopedWorktreeIdRow(deps, id, 'local', reads))
    )
    expect(resolved.every((row) => row !== null)).toBe(true)
    expect(getReposCalls).toBe(1)
  })
})
