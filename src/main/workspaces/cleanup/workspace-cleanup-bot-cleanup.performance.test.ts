import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { Repo } from '../../../shared/repository/repo-types'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { BotItemsStore } from '../../bots/bot-items-store'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/journal-domain-schema'
import { JournalSqlScope } from '../../native-chat/agent-session-journal/journal-sql-scope'
import {
  CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS,
  readMigratedSavedUsageLimitCut
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { readJournalSqlUsageLimitCutBounded } from '../../native-chat/agent-session-journal/journal-sql-status-cuts'
import { buildBotAutomationIndex, isPotentialBotSummary } from './workspace-cleanup-bot-holds'
import { readBotOrchestrationSnapshot } from './workspace-cleanup-bot-orchestration'
import {
  createBotUsageLimitHoldChecker,
  type BotUsageLimitHoldHost
} from './workspace-cleanup-bot-usage-limit'
import { decideWorkspaceCleanups } from './workspace-cleanup-removal-step'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'

const NOW = 1_800_000_000_000
const OLD_ACTIVITY = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const openDbs: { dispose?: () => void; close?: () => void }[] = []

afterEach(() => {
  while (openDbs.length > 0) {
    const db = openDbs.pop()!
    db.dispose?.()
    db.close?.()
  }
})

function captureExecutedPlans<T>(
  db: Database,
  fn: () => T
): { result: T; plans: { sql: string; details: string[] }[] } {
  const plans: { sql: string; details: string[] }[] = []
  const origPrepare = db.prepare.bind(db)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture wraps prepare to capture EXPLAIN QUERY PLAN for executed production SELECT statements.
  const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    const stmt = origPrepare(sql)
    if (/^\s*SELECT\b/i.test(sql)) {
      const origAll = stmt.all.bind(stmt)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture wraps stmt.all to explain the exact query parameters.
      stmt.all = ((...args: Parameters<typeof origAll>) => {
        const rows = origPrepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args)
        plans.push({
          sql,
          details: rows.map((row) => String(row.detail ?? ''))
        })
        return origAll(...args)
      }) as typeof stmt.all
    }
    return stmt
  }) as typeof db.prepare)
  try {
    return { result: fn(), plans }
  } finally {
    spy.mockRestore()
  }
}

function seedBotItemsPerfDb(args: {
  liveLinks: number
  closedHistoryLinks: number
  unrelatedOpenItems: number
  unrelatedOwedItems: number
  closedFileLinks: number
}): BotItemsStore {
  const store = BotItemsStore.open(':memory:')
  openDbs.push({ dispose: () => store.dispose() })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture reads internal SQLite db handle from BotItemsStore.
  const storeWithDb = store as unknown as {
    db: {
      exec: (sql: string) => void
      prepare: (sql: string) => { run: (...args: unknown[]) => unknown }
    }
  }
  const db = storeWithDb.db
  db.exec('BEGIN')
  const insertItem = db.prepare(
    `INSERT INTO items (
       uid, number, owner_bot_id, chat_id, source, title, status,
       version, last_event_id, last_activity_at, created_at, updated_at, closed_at
     ) VALUES (?, ?, 'bot-1', 'chat-1', '{"kind":"home","title":"Home"}', 'item', ?, 1, 1, 1, 1, 1, ?)`
  )
  const insertLink = db.prepare(
    `INSERT INTO item_links (item_uid, kind, ref, added_event) VALUES (?, ?, ?, 1)`
  )
  const insertOwedEvent = db.prepare(
    `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
     VALUES (?, 'commented', '{"kind":"owner"}', '{"text":"hi"}', 'owed', 1, 1)`
  )
  let num = 1
  for (let i = 0; i < args.liveLinks; i++) {
    const uid = `live-${i}`
    insertItem.run(uid, num++, 'working', null)
    insertLink.run(uid, 'dispatch', `disp-${i}`)
    insertLink.run(uid, 'pr', `https://github.com/org/repo/pull/${i + 1}`)
    insertLink.run(uid, 'automation', `auto-${i}`)
  }
  for (let i = 0; i < args.closedHistoryLinks; i++) {
    const uid = `hist-${i}`
    insertItem.run(uid, num++, 'done', 1)
    insertLink.run(uid, 'dispatch', `disp-${i % Math.max(1, args.liveLinks)}`)
    insertLink.run(
      uid,
      'pr',
      `https://github.com/org/repo/pull/${(i % Math.max(1, args.liveLinks)) + 1}`
    )
    insertLink.run(uid, 'automation', `auto-${i % Math.max(1, args.liveLinks)}`)
  }
  for (let i = 0; i < args.unrelatedOpenItems; i++) {
    const uid = `open-unrelated-${i}`
    insertItem.run(uid, num++, 'working', null)
  }
  for (let i = 0; i < args.unrelatedOwedItems; i++) {
    const uid = `owed-unrelated-${i}`
    insertItem.run(uid, num++, 'done', 1)
    insertOwedEvent.run(uid)
  }
  for (let i = 0; i < args.closedFileLinks; i++) {
    const uid = `closed-file-${i}`
    insertItem.run(uid, num++, 'done', 1)
    insertLink.run(uid, 'file', `/tmp/old-wt-${i}/file.txt`)
  }
  db.exec('COMMIT')
  return store
}

describe('bot worktree cleanup N/10N performance contracts', () => {
  it('Perf #1: targeted bot-item queries stay O(active matches) across 10x closed history and 10x unrelated owed debt', () => {
    const small = seedBotItemsPerfDb({
      liveLinks: 256,
      closedHistoryLinks: 1_000,
      unrelatedOpenItems: 0,
      unrelatedOwedItems: 1_000,
      closedFileLinks: 0
    })
    const large = seedBotItemsPerfDb({
      liveLinks: 256,
      closedHistoryLinks: 10_000,
      unrelatedOpenItems: 0,
      unrelatedOwedItems: 10_000,
      closedFileLinks: 0
    })
    const dispatches = Array.from({ length: 256 }, (_, i) => `disp-${i}`)
    const prs = Array.from({ length: 256 }, (_, i) => `https://github.com/org/repo/pull/${i + 1}`)
    const automations = Array.from({ length: 256 }, (_, i) => `auto-${i}`)

    const smallRes = small.activeCleanupHolds({ dispatches, prs, automations, includeFiles: false })
    // Verify active_item_links never retains closed history or unrelated owed items without links,
    // and capture EXPLAIN QUERY PLAN for the exact SQL executed by activeCleanupHolds.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture reads internal SQLite db handle from BotItemsStore.
    const largeDb = (large as unknown as { db: Database }).db
    const { result: largeRes, plans: largePlans } = captureExecutedPlans(largeDb, () =>
      large.activeCleanupHolds({ dispatches, prs, automations, includeFiles: false })
    )
    expect(smallRes.verified).toBe(true)
    expect(smallRes.dispatches).toHaveLength(256)
    expect(largeRes.dispatches).toHaveLength(256)
    expect(largeRes.prs).toHaveLength(256)
    expect(largeRes.automations).toHaveLength(256)

    const activeRows = Number(
      largeDb.prepare('SELECT COUNT(*) AS c FROM active_item_links').get()?.c
    )
    expect(activeRows).toBe(256 * 3)

    const allPlanLines = largePlans.flatMap((entry) => entry.details)
    expect(largePlans.length).toBeGreaterThanOrEqual(4)
    expect(allPlanLines.some((line) => line.includes('SEARCH l USING PRIMARY KEY'))).toBe(true)
    expect(allPlanLines.some((line) => line.includes('idx_active_item_links_pr_nocase'))).toBe(true)
    expect(
      allPlanLines.some(
        (line) =>
          (line.includes('item_links') && !line.includes('active_item_links')) ||
          /\bSCAN (items|item_events|item_links|active_item_links|l)\b/.test(line)
      )
    ).toBe(false)
  })

  it('Perf #2: file-link cleanup reads never scan unrelated active items across 750 vs 7,500 open items', () => {
    const small = seedBotItemsPerfDb({
      liveLinks: 0,
      closedHistoryLinks: 0,
      unrelatedOpenItems: 750,
      unrelatedOwedItems: 0,
      closedFileLinks: 256
    })
    const large = seedBotItemsPerfDb({
      liveLinks: 0,
      closedHistoryLinks: 0,
      unrelatedOpenItems: 7_500,
      unrelatedOwedItems: 0,
      closedFileLinks: 256
    })
    expect(
      small.activeCleanupHolds({ dispatches: [], prs: [], automations: [], includeFiles: true })
        .files
    ).toEqual([])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture reads internal SQLite db handle from BotItemsStore.
    const largeDb = (large as unknown as { db: Database }).db
    const { result: largeFileRes, plans: filePlans } = captureExecutedPlans(largeDb, () =>
      large.activeCleanupHolds({ dispatches: [], prs: [], automations: [], includeFiles: true })
    )
    expect(largeFileRes.files).toEqual([])
    expect(Number(largeDb.prepare('SELECT COUNT(*) AS c FROM active_item_links').get()?.c)).toBe(0)
    const filePlanLines = filePlans.flatMap((entry) => entry.details)
    expect(
      filePlanLines.some((line) =>
        line.includes('SEARCH active_item_links USING PRIMARY KEY (kind=?)')
      )
    ).toBe(true)
    expect(filePlanLines.some((line) => /\bSCAN (items|active_item_links)\b/.test(line))).toBe(
      false
    )
  })

  it('Perf #3: orchestration unread-report queries pin idx_messages_unread_worker_reports and skip 10k unrelated unread status rows', () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.push({ close: () => db.close() })
    db.db.exec('BEGIN')
    db.db.prepare(`INSERT INTO runs (id, objective) VALUES ('run-1', 'perf')`).run()
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_handle, status)
         VALUES ('disp-target', 'run-1', 'task-1', 'worker:target', 'completed')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle, effects)
         VALUES ('disp-target', 'succeeded', 'repo-1::/tmp/wt-target', 'worker:target',
                 '[{"kind":"worktree","id":"repo-1::/tmp/wt-target","action":"created_child"}]')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources (
           id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle,
           ownership_state, release_state
         ) VALUES ('res-1', 'disp-target', 'disp-target', 'repo-1::/tmp/wt-target', 'worker:target', 'released', 'released')`
      )
      .run()
    const insertStatus = db.db.prepare(
      `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, read, delivery_contract)
       VALUES (?, 'run-1', ?, 'coord', 's', '', 'status', 0, 'current_delivery')`
    )
    for (let i = 0; i < 10_000; i++) {
      insertStatus.run(`msg-status-${i}`, i === 0 ? 'worker:target' : `worker:other-${i}`)
    }
    db.db.exec('COMMIT')

    // Unanalyzed schema: capture EXPLAIN QUERY PLAN on the exact queries executed by readBotOrchestrationSnapshot
    // and assert idx_messages_unread_worker_reports is used (0 status rows in index).
    const { result: before, plans: orchPlans } = captureExecutedPlans(db.db, () =>
      readBotOrchestrationSnapshot({
        getOrchestrationDb: () => db,
        worktreeIds: ['repo-1::/tmp/wt-target'],
        bots: []
      })
    )
    const orchPlanLines = orchPlans.flatMap((entry) => entry.details)
    expect(
      orchPlanLines.some((line) =>
        line.includes('SEARCH m USING INDEX idx_messages_unread_worker_reports')
      )
    ).toBe(true)
    expect(before.status).toBe('ok')
    if (before.status === 'ok') {
      expect(before.byWorktreeId.get('repo-1::/tmp/wt-target')?.hasUnreadReport).toBe(false)
    }

    // Control: adding one real unread worker_done report MUST hold the worktree.
    db.db
      .prepare(
        `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, read, delivery_contract)
         VALUES ('msg-report-1', 'run-1', 'worker:target', 'coord', 'done', 'ok', 'worker_done', 0, 'current_delivery')`
      )
      .run()
    const after = readBotOrchestrationSnapshot({
      getOrchestrationDb: () => db,
      worktreeIds: ['repo-1::/tmp/wt-target'],
      bots: []
    })
    expect(after.status).toBe('ok')
    if (after.status === 'ok') {
      expect(after.byWorktreeId.get('repo-1::/tmp/wt-target')?.hasUnreadReport).toBe(true)
    }
  })

  it('Perf #4: gates host-blocked worktrees before cold I/O, never promotes legacy conversions, caps cold reads, and honors abort', async () => {
    const repo: Repo = {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getProjects: () => [],
      getSettings: () => ({})
    })
    const makeWorkspace = (
      index: number,
      blockers: WorkspaceCleanupWorkspace['input']['blockers']
    ): WorkspaceCleanupWorkspace => ({
      ref: {
        worktreeId: `repo-1::/tmp/wt-${index}`,
        repoId: repo.id,
        repoName: repo.displayName,
        displayName: `wt-${index}`,
        branch: `bot/${index}`,
        path: `/tmp/wt-${index}`
      },
      repo,
      policy: {
        source: 'global',
        rules: getDefaultWorkspaceCleanupRules(),
        inactiveActionSupported: false
      },
      input: {
        reasons: ['bot-workspace'],
        blockers,
        lastActivityAt: OLD_ACTIVITY,
        git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW }
      },
      hasDedicatedBotProvenance: true,
      paneAgentStates: new Map(),
      removing: false,
      identity: `local|repo-1::/tmp/wt-${index}`,
      folderSiblings: [],
      localFolderKey: null,
      findPairedHeldFolders: async () => new Set(),
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })

    // 1. 750 host-blocked worktrees -> ZERO cold usage-limit reads.
    const coldCallSpy = vi.fn(async () => 'none' as const)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    const runtimeStub = {
      listTerminals: async () => ({ truncated: false, terminals: [] }),
      getLocalProvider: () => ({ listProcesses: async () => [] })
    } as unknown as OrcaRuntimeService
    const heldWorkspaces = Array.from({ length: 750 }, (_, i) =>
      makeWorkspace(i, ['active-workspace'])
    )
    const heldResults = await decideWorkspaceCleanups(runtimeStub, heldWorkspaces, NOW, {
      store,
      usageLimitChecker: {
        checkWorkspace: coldCallSpy,
        coldReadsUsed: () => 0,
        dispose: () => {}
      }
    })
    expect(heldResults.every((r) => r.action === 'keep' && r.cause === 'active-workspace')).toBe(
      true
    )
    expect(coldCallSpy).not.toHaveBeenCalled()

    // 2. Legacy unconverted journal -> readMigratedSavedUsageLimitCut returns 'unmigrated' without calling conversions.
    const sessionEpochSpy = vi.fn(async () => null)
    const pointSpy = vi.fn()
    const legacyRead = await readMigratedSavedUsageLimitCut(
      {
        sessionEpoch: sessionEpochSpy,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
        readers: { point: pointSpy } as never
      },
      'legacy-chat-1'
    )
    expect(legacyRead).toEqual({ kind: 'unmigrated' })
    expect(sessionEpochSpy).toHaveBeenCalledTimes(1)
    expect(pointSpy).not.toHaveBeenCalled()

    // 3. 50 eligible worktrees -> strictly sequential, capped at MAX_CLEANUP_COLD_USAGE_LIMIT_READS (16), rest held fail-closed.
    let inFlight = 0
    let maxInFlight = 0
    let readCalls = 0
    const host: BotUsageLimitHoldHost = {
      deps: {
        store: {
          getRecord: () => null,
          listVisibleSessionIds: () => [],
          listBackgroundSessionIds: () => [],
          isSessionTabVisible: () => true,
          isSessionInBackground: () => false,
          listWorkspaceSessions: (loc) => ({
            sessionIds: loc.wslDistro === null ? [`sess-${loc.workspaceId}`] : [],
            hasUnreadable: false
          })
        }
      },
      usageLimitContinue: {
        isSessionCachedOrLoaded: () => false,
        readCleanupUsageLimitWait: async () => {
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          readCalls += 1
          await Promise.resolve()
          inFlight -= 1
          return 'none'
        }
      }
    }
    const cappedChecker = createBotUsageLimitHoldChecker({ store, getHost: () => host })
    const eligibleWorkspaces = Array.from({ length: 50 }, (_, i) => makeWorkspace(i, []))
    const eligibleResults = await decideWorkspaceCleanups(runtimeStub, eligibleWorkspaces, NOW, {
      store,
      usageLimitChecker: cappedChecker
    })
    expect(maxInFlight).toBe(1)
    expect(readCalls).toBe(16)
    expect(cappedChecker.coldReadsUsed()).toBe(16)
    const deletedSlice = eligibleResults.slice(0, 16)
    const heldSlice = eligibleResults.slice(16)
    expect(deletedSlice).toHaveLength(16)
    expect(deletedSlice.every((r) => r.action === 'delete')).toBe(true)
    expect(heldSlice).toHaveLength(34)
    expect(
      heldSlice.every((r) => r.action === 'keep' && r.cause === 'bot-storage-unverified')
    ).toBe(true)

    // 4. Abort before admission -> ZERO cold reads and fail-closed.
    const abortController = new AbortController()
    abortController.abort()
    const abortedReadSpy = vi.fn(async () => 'none' as const)
    const abortedChecker = createBotUsageLimitHoldChecker({
      store,
      signal: abortController.signal,
      getHost: () => ({
        ...host,
        usageLimitContinue: {
          isSessionCachedOrLoaded: () => false,
          readCleanupUsageLimitWait: abortedReadSpy
        }
      })
    })
    expect(
      await abortedChecker.checkWorkspace({
        worktreeId: 'repo-1::/tmp/wt-0',
        path: '/tmp/wt-0',
        repo
      })
    ).toBe('unverified')
    expect(abortedReadSpy).not.toHaveBeenCalled()

    // 5. Incremental open-chat indexing stays O(chats) both when unchanged and when retiring chats across N=750/100 and 10N=7,500/1,000.
    const measureOpenChatLookups = async (
      workspacesCount: number,
      chatsCount: number,
      retireEachCheck: boolean
    ) => {
      const listeners = new Set<(sessionIds: readonly string[], tabsChanged: boolean) => void>()
      const openChats = new Set(Array.from({ length: chatsCount }, (_, i) => `unrelated-${i}`))
      let getRecordCalls = 0
      const recordHost: BotUsageLimitHoldHost = {
        deps: {
          store: {
            listWorkspaceSessions: () => ({ sessionIds: [], hasUnreadable: false }),
            listVisibleSessionIds: () => [...openChats],
            listBackgroundSessionIds: () => [],
            isSessionTabVisible: (id) => openChats.has(id),
            isSessionInBackground: () => false,
            onRecordsChanged: (listener) => {
              listeners.add(listener)
              return () => listeners.delete(listener)
            },
            getRecord: (id) => {
              getRecordCalls += 1
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the minimal record location fields read by checkWorkspace.
              return {
                sessionId: id,
                location: { executionHostId: 'local', workspaceId: 'repo-1::/tmp/other' }
              } as unknown as ReturnType<BotUsageLimitHoldHost['deps']['store']['getRecord']>
            }
          }
        },
        usageLimitContinue: {
          isSessionCachedOrLoaded: () => true,
          readCleanupUsageLimitWait: async () => 'none'
        }
      }
      const indexChecker = createBotUsageLimitHoldChecker({ store, getHost: () => recordHost })
      try {
        for (let i = 0; i < workspacesCount; i++) {
          expect(
            await indexChecker.checkWorkspace({
              worktreeId: `repo-1::/tmp/wt-scale-${i}`,
              path: `/tmp/wt-scale-${i}`,
              repo
            })
          ).toBe('none')
          if (retireEachCheck && i < chatsCount) {
            const retired = `unrelated-${i}`
            openChats.delete(retired)
            for (const listener of listeners) {
              listener([retired], true)
            }
          }
        }
      } finally {
        indexChecker.dispose()
      }
      expect(listeners.size).toBe(0)
      return getRecordCalls
    }
    expect(await measureOpenChatLookups(750, 100, false)).toBe(100)
    expect(await measureOpenChatLookups(7_500, 1_000, false)).toBe(1_000)
    expect(await measureOpenChatLookups(750, 100, true)).toBe(100)
    expect(await measureOpenChatLookups(7_500, 1_000, true)).toBe(1_000)
  })

  it('Perf #5/#6/#7/#8: excludes human workers from bot-only gate, bounds unread provenance & open-item triggers, and caps cold journal history scans', async () => {
    // 1. Human orchestration workers (botOwnedDispatch=false) must NOT enter potentialBotIds at N=750 or 10N=7,500.
    const store = partialRuntimeStore({ getRepos: () => [], getSettings: () => ({}) })
    const automationIndex = buildBotAutomationIndex(store)
    for (const count of [750, 7_500]) {
      const orchMap = new Map<
        string,
        {
          dispatchIds: string[]
          hasActiveOrRetainedWorker: boolean
          hasPendingQuestion: boolean
          hasUnreadReport: boolean
          hasRemoteCoordinatorDispatch: boolean
          botOwnedDispatch: boolean
          createdWorkerStartedAt: number | null
          settled: boolean
        }
      >()
      let admitted = 0
      for (let i = 0; i < count; i++) {
        const worktreeId = `repo-1::/tmp/human-worker-${i}`
        orchMap.set(worktreeId, {
          dispatchIds: [`disp-${i}`],
          hasActiveOrRetainedWorker: false,
          hasPendingQuestion: false,
          hasUnreadReport: false,
          hasRemoteCoordinatorDispatch: false,
          botOwnedDispatch: false,
          createdWorkerStartedAt: 100,
          settled: true
        })
        if (
          isPotentialBotSummary({
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
            summary: { worktreeId } as never,
            store,
            botHomeKeys: new Set(),
            automationIndex,
            orchestrationByWorktreeId: orchMap,
            orchestrationUnverified: false
          })
        ) {
          admitted += 1
        }
      }
      expect(admitted).toBe(0)
    }

    // 2. Unread provenance side table: 10k read status provenance rows => PK search with 0 message scans; real unread report still holds.
    const orchDb = new OrchestrationDb(':memory:')
    openDbs.push({ close: () => orchDb.close() })
    orchDb.db.exec('BEGIN')
    orchDb.db.prepare(`INSERT INTO runs (id, objective) VALUES ('run-p', 'perf')`).run()
    orchDb.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_handle, status)
         VALUES ('disp-p', 'run-p', 'task-p', 'worker:p', 'completed')`
      )
      .run()
    orchDb.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle, effects)
         VALUES ('disp-p', 'succeeded', 'repo-1::/tmp/wt-p', 'worker:p', '[]')`
      )
      .run()
    const insMsg = orchDb.db.prepare(
      `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, read, delivery_contract)
       VALUES (?, 'run-p', 'worker:p', 'coord', 's', '', 'status', 1, 'current_delivery')`
    )
    const insProv = orchDb.db.prepare(
      `INSERT INTO message_dispatch_provenance (message_id, dispatch_id, task_id) VALUES (?, 'disp-p', 'task-p')`
    )
    for (let i = 0; i < 10_000; i++) {
      insMsg.run(`msg-p-${i}`)
      insProv.run(`msg-p-${i}`)
    }
    orchDb.db.exec('COMMIT')

    expect(
      Number(
        orchDb.db.prepare(`SELECT COUNT(*) AS n FROM unread_worker_report_dispatches`).get()?.n
      )
    ).toBe(0)

    orchDb.db
      .prepare(
        `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, read, delivery_contract)
         VALUES ('msg-done-real', 'run-p', 'worker:other', 'coord', 'done', '', 'worker_done', 0, 'current_delivery')`
      )
      .run()
    insProv.run('msg-done-real')
    const { result: heldSnap, plans: provPlans } = captureExecutedPlans(orchDb.db, () =>
      readBotOrchestrationSnapshot({
        getOrchestrationDb: () => orchDb,
        worktreeIds: ['repo-1::/tmp/wt-p'],
        bots: []
      })
    )
    expect(
      provPlans
        .flatMap((entry) => entry.details)
        .some((l) => l.includes('SEARCH u USING PRIMARY KEY'))
    ).toBe(true)
    expect(heldSnap.status).toBe('ok')
    if (heldSnap.status === 'ok') {
      expect(heldSnap.byWorktreeId.get('repo-1::/tmp/wt-p')?.hasUnreadReport).toBe(true)
    }
    orchDb.db.prepare(`UPDATE messages SET read = 1 WHERE id = 'msg-done-real'`).run()
    expect(
      Number(
        orchDb.db.prepare(`SELECT COUNT(*) AS n FROM unread_worker_report_dispatches`).get()?.n
      )
    ).toBe(0)

    // 3. Open item with 100 links: owed mail insert + ack must NOT touch active_item_links (total_changes delta = 1, not 101).
    const itemsStore = BotItemsStore.open(':memory:')
    openDbs.push({ dispose: () => itemsStore.dispose() })
    const item = itemsStore.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home' },
        title: 'Many links open item',
        status: 'working',
        links: Array.from({ length: 100 }, (_, i) => ({ kind: 'dispatch' as const, ref: `d-${i}` }))
      },
      { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture reads internal SQLite db handle from BotItemsStore.
    const itemsStoreWithDb = itemsStore as unknown as {
      db: {
        db: {
          prepare: (s: string) => {
            run: (...a: unknown[]) => { changes: number; lastInsertRowid: number }
            get: () => { c: number }
          }
        }
      }
    }
    const rawItemsDb = itemsStoreWithDb.db.db
    const beforeIns = rawItemsDb.prepare('SELECT total_changes() AS c').get().c
    const ins = rawItemsDb
      .prepare(
        `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
         VALUES (?, 'comment', '{"kind":"owner"}', '{}', 'owed', 1, ?)`
      )
      .run(item.uid, NOW)
    const afterIns = rawItemsDb.prepare('SELECT total_changes() AS c').get().c
    expect(afterIns - beforeIns).toBe(1)
    rawItemsDb.prepare(`UPDATE item_events SET mail = 'sent' WHERE id = ?`).run(ins.lastInsertRowid)
    const afterAck = rawItemsDb.prepare('SELECT total_changes() AS c').get().c
    expect(afterAck - afterIns).toBe(1)

    // 4. Bounded cold journal usage-limit cut stops at maxRows and never pulls past exhaustion.
    let yielded = 0
    const cmdBody = { kind: 'message', role: 'user', command: { name: 'status' } }
    const emptyPendingDb = new Database(':memory:')
    openDbs.push({ close: () => emptyPendingDb.close() })
    migrateJournalDomainSchema(emptyPendingDb)
    const emptyScope = new JournalSqlScope(emptyPendingDb, 'chat-bound', 'epoch-1')
    const makeMockState = () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      ({
        scope: emptyScope,
        inputForItem: () => undefined,
        displayed: () => ({ sequence: 100, body: cmdBody }),
        select: ({ kind }: { kind: string }) => ({
          *[Symbol.iterator]() {
            for (let i = kind === 'users' ? 1000 : 0; i > 0; i--) {
              yielded += 1
              yield {
                position: { sequence: i, sequenceIndex: 0, ordinal: 0 },
                item: { itemId: `cmd-${i}`, sequence: i, body: cmdBody }
              }
            }
          }
        })
      }) as never
    expect(readJournalSqlUsageLimitCutBounded(makeMockState(), 0)).toEqual({
      bounded: true,
      cut: null
    })
    expect(yielded).toBe(0)
    const boundedResult = readJournalSqlUsageLimitCutBounded(
      makeMockState(),
      CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS
    )
    expect(boundedResult).toEqual({ bounded: true, cut: null })
    expect(yielded).toBeLessThanOrEqual(CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS)
  })
})
