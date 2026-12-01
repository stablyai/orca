import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { Repo } from '../../../shared/repository/repo-types'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { BotItemsStore } from '../../bots/bot-items-store'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { ensureAgentSessionAttachmentClaimTables } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainItem } from '../../native-chat/agent-session-journal/journal-domain-item'
import { insertJournalDomainImportedSubmission } from '../../native-chat/agent-session-journal/journal-domain-import-submissions'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/journal-domain-schema'
import { JournalSqlScope } from '../../native-chat/agent-session-journal/journal-sql-scope'
import { JournalSqlStatusContext } from '../../native-chat/agent-session-journal/journal-sql-status-context'
import {
  CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS,
  readMigratedSavedUsageLimitCut,
  usageLimitContinueMessageId,
  usageLimitContinueTag
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { readJournalSqlUsageLimitCutBounded } from '../../native-chat/agent-session-journal/journal-sql-status-cuts'
import { buildBotAutomationIndex, isPotentialBotSummary } from './workspace-cleanup-bot-holds'
import { readBotOrchestrationSnapshot } from './workspace-cleanup-bot-orchestration'
import {
  createBotUsageLimitHoldChecker,
  MAX_CLEANUP_COLD_USAGE_LIMIT_READS,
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

function explainDetails(
  db: { prepare: (sql: string) => { all: (...args: never[]) => unknown[] } },
  sql: string,
  ...params: unknown[]
): string[] {
  const rows = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all as (...args: unknown[]) => unknown[])(
    ...params
  )
  return rows.map((row) => String((row as Record<string, unknown>).detail ?? ''))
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
  const db = (
    store as unknown as {
      db: {
        exec: (sql: string) => void
        prepare: (sql: string) => { run: (...args: unknown[]) => unknown }
      }
    }
  ).db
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
    const largeRes = large.activeCleanupHolds({ dispatches, prs, automations, includeFiles: false })
    expect(smallRes.verified).toBe(true)
    expect(smallRes.dispatches).toHaveLength(256)
    expect(largeRes.dispatches).toHaveLength(256)
    expect(largeRes.prs).toHaveLength(256)
    expect(largeRes.automations).toHaveLength(256)

    // Verify active_item_links never retains closed history or unrelated owed items without links.
    const largeDb = (
      large as unknown as {
        db: {
          prepare: (sql: string) => {
            get: () => Record<string, unknown>
            all: (...args: unknown[]) => unknown[]
          }
        }
      }
    ).db
    const activeRows = Number(
      largeDb.prepare('SELECT COUNT(*) AS c FROM active_item_links').get().c
    )
    expect(activeRows).toBe(256 * 3)

    // Verify query plans seek active_item_links directly without touching item_links, items, or item_events.
    const dispatchPlan = explainDetails(
      largeDb,
      `SELECT DISTINCT l.ref
         FROM json_each(?) AS target
         CROSS JOIN active_item_links AS l
           ON l.kind = 'dispatch' AND l.ref = target.value`,
      JSON.stringify(dispatches)
    )
    expect(dispatchPlan.some((line) => line.includes('SEARCH l USING PRIMARY KEY'))).toBe(true)
    expect(
      dispatchPlan.some(
        (line) => line.includes('item_links') && !line.includes('active_item_links')
      )
    ).toBe(false)

    const prPlan = explainDetails(
      largeDb,
      `SELECT DISTINCT l.ref
         FROM json_each(?) AS target
         CROSS JOIN active_item_links AS l INDEXED BY idx_active_item_links_pr_nocase
           ON l.kind = 'pr' AND l.ref = target.value COLLATE NOCASE`,
      JSON.stringify(prs)
    )
    expect(prPlan.some((line) => line.includes('idx_active_item_links_pr_nocase'))).toBe(true)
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
    expect(
      large.activeCleanupHolds({ dispatches: [], prs: [], automations: [], includeFiles: true })
        .files
    ).toEqual([])

    const largeDb = (
      large as unknown as {
        db: {
          prepare: (sql: string) => {
            get: () => Record<string, unknown>
            all: (...args: unknown[]) => unknown[]
          }
        }
      }
    ).db
    expect(Number(largeDb.prepare('SELECT COUNT(*) AS c FROM active_item_links').get().c)).toBe(0)
    const filePlan = explainDetails(
      largeDb,
      `SELECT DISTINCT ref FROM active_item_links WHERE kind = 'file'`
    )
    expect(
      filePlan.some((line) => line.includes('SEARCH active_item_links USING PRIMARY KEY (kind=?)'))
    ).toBe(true)
    expect(filePlan.some((line) => line.includes('SCAN items'))).toBe(false)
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

    // Unanalyzed schema: EXPLAIN QUERY PLAN must pin idx_messages_unread_worker_reports (0 status rows in index).
    const plan = explainDetails(
      db.db,
      `SELECT DISTINCT m.from_handle
         FROM json_each(?) AS target
         CROSS JOIN messages AS m INDEXED BY idx_messages_unread_worker_reports
           ON m.from_handle = target.value
        WHERE m.read = 0
          AND m.delivery_contract <> 'audit_only'
          AND m.type IN ('worker_done', 'escalation', 'merge_ready', 'handoff', 'decision_gate', 'question')`,
      JSON.stringify(['worker:target'])
    )
    expect(
      plan.some((line) => line.includes('SEARCH m USING INDEX idx_messages_unread_worker_reports'))
    ).toBe(true)

    // With 10k unread status messages and 0 reports, hasUnreadReport must be false.
    const before = readBotOrchestrationSnapshot({
      getOrchestrationDb: () => db,
      worktreeIds: ['repo-1::/tmp/wt-target'],
      bots: []
    })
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
        coldReadsUsed: () => 0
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
    expect(readCalls).toBe(MAX_CLEANUP_COLD_USAGE_LIMIT_READS)
    expect(cappedChecker.coldReadsUsed()).toBe(MAX_CLEANUP_COLD_USAGE_LIMIT_READS)
    expect(
      eligibleResults
        .slice(0, MAX_CLEANUP_COLD_USAGE_LIMIT_READS)
        .every((r) => r.action === 'delete')
    ).toBe(true)
    expect(
      eligibleResults
        .slice(MAX_CLEANUP_COLD_USAGE_LIMIT_READS)
        .every((r) => r.action === 'keep' && r.cause === 'bot-storage-unverified')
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

    const provPlan = explainDetails(
      orchDb.db,
      `SELECT DISTINCT u.dispatch_id
         FROM json_each(?) AS target
         CROSS JOIN unread_worker_report_dispatches AS u
           ON u.dispatch_id = target.value`,
      JSON.stringify(['disp-p'])
    )
    expect(provPlan.some((l) => l.includes('SEARCH u USING PRIMARY KEY'))).toBe(true)
    expect(
      (
        orchDb.db.prepare(`SELECT COUNT(*) AS n FROM unread_worker_report_dispatches`).get() as {
          n: number
        }
      ).n
    ).toBe(0)

    orchDb.db
      .prepare(
        `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, read, delivery_contract)
         VALUES ('msg-done-real', 'run-p', 'worker:other', 'coord', 'done', '', 'worker_done', 0, 'current_delivery')`
      )
      .run()
    insProv.run('msg-done-real')
    const heldSnap = readBotOrchestrationSnapshot({
      getOrchestrationDb: () => orchDb,
      worktreeIds: ['repo-1::/tmp/wt-p'],
      bots: []
    })
    expect(heldSnap.status).toBe('ok')
    if (heldSnap.status === 'ok') {
      expect(heldSnap.byWorktreeId.get('repo-1::/tmp/wt-p')?.hasUnreadReport).toBe(true)
    }
    orchDb.db.prepare(`UPDATE messages SET read = 1 WHERE id = 'msg-done-real'`).run()
    expect(
      (
        orchDb.db.prepare(`SELECT COUNT(*) AS n FROM unread_worker_report_dispatches`).get() as {
          n: number
        }
      ).n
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
    const rawItemsDb = (
      itemsStore as unknown as {
        db: {
          db: {
            prepare: (s: string) => {
              run: (...a: unknown[]) => { changes: number; lastInsertRowid: number }
              get: () => { c: number }
            }
          }
        }
      }
    ).db.db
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

    // 4. Bounded cold journal usage-limit cut stops at maxRows instead of decoding 1,000+ command-history tail rows.
    let yielded = 0
    const cmdBody = { kind: 'message', role: 'user', command: { name: 'status' } }
    const boundedResult = readJournalSqlUsageLimitCutBounded(
      {
        statusInputs: () => [],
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
      } as never,
      CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS
    )
    expect(boundedResult).toEqual({ bounded: true, cut: null })
    expect(yielded).toBeLessThanOrEqual(CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS + 1)
  })

  it('bounds SQLite row reads on failed usage-limit continuations across N and 10N command turns and preserves small chains', () => {
    const runScenario = (commandTurnCount: number, prevExtraStatuses = 0) => {
      const db = new Database(':memory:')
      openDbs.push({ close: () => db.close() })
      const target = { sessionId: 'chat-cont', epoch: 'epoch-1' }
      migrateJournalDomainSchema(db)
      ensureAgentSessionAttachmentClaimTables(db)
      db.prepare(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
         VALUES(?,?,?,0,1)`
      ).run(target.sessionId, 'ws-1', target.epoch)

      const append = (
        id: string,
        body: Parameters<typeof applyJournalDomainItem>[2]['body'],
        at: number,
        turnItemId?: string
      ) =>
        applyJournalDomainItem(
          db,
          target,
          {
            kind: 'item',
            identity: { provider: 'orca', clientMessageId: id },
            body,
            options: {
              fence: 1,
              turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' }
            }
          },
          at
        )
      const appendTurn = (
        id: string,
        outcome: 'success' | 'failure',
        at: number,
        userItemId?: string
      ) =>
        append(
          id,
          {
            kind: 'turn',
            turnId: id,
            ...(userItemId ? { userItemId } : {}),
            state: 'completed',
            outcome,
            startedAt: at - 1,
            completedAt: at
          },
          at
        )
      const appendLimit = (id: string, resetsAt: number, at: number, turnItemId: string) =>
        append(
          id,
          {
            kind: 'status',
            ...agentSessionFailureWords(
              agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } }),
              { surface: 'row' }
            )
          },
          at,
          turnItemId
        )

      const key = (clientMessageId: string) =>
        agentJournalItemKey({ provider: 'orca', clientMessageId })
      const prevTurnItemId = key('turn-prev')
      const prevResetsAt = NOW + 60_000
      const contMessageId = usageLimitContinueMessageId(
        NOW + 90_000,
        usageLimitContinueTag({ turnItemId: prevTurnItemId, resetsAt: prevResetsAt }),
        '0123456789abcdef'
      )
      const contTurnItemId = key('turn-cont')

      db.exec('BEGIN IMMEDIATE')
      appendTurn('turn-prev', 'failure', NOW + 1_000)
      for (let i = 0; i < prevExtraStatuses; i++) {
        append(
          `prev-status-${i}`,
          { kind: 'status', tone: 'info', text: `status ${i}` },
          NOW + 1_500 + i,
          prevTurnItemId
        )
      }
      appendLimit('turn-prev-limit', prevResetsAt, NOW + 2_000 + prevExtraStatuses, prevTurnItemId)
      for (let i = 0; i < commandTurnCount; i++) {
        append(
          `cmd-user-${i}`,
          {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: '/status' }],
            command: { name: 'status' }
          },
          NOW + 3_000 + i * 2
        )
        appendTurn(`cmd-turn-${i}`, 'success', NOW + 3_001 + i * 2, key(`cmd-user-${i}`))
      }
      insertJournalDomainImportedSubmission(db, target, {
        submission: {
          clientMessageId: contMessageId,
          origin: 'host',
          payloadFingerprint: `fp-${contMessageId}`,
          providerItemId: null,
          reason: null,
          submittedAt: NOW + 90_000,
          resolvedAt: NOW + 90_000,
          fence: 1,
          dispatchState: 'accepted',
          acceptedSequence: 1
        },
        sequence: 1,
        index: 0,
        ordinal: 1,
        candidate: false,
        admittedPersonal: false,
        echoObserved: true,
        handover: null,
        handoverPlace: null,
        rejection: null,
        presentationMember: false,
        normalizedHandOff: false,
        carries: [],
        admission: {
          body: null,
          providerHandle: null,
          fence: 1,
          scope: null,
          familyId: contMessageId,
          origin: 'host',
          sourceKind: null,
          options: null
        }
      })
      append(
        contMessageId,
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Continue' }] },
        NOW + 90_000
      )
      appendTurn('turn-cont', 'failure', NOW + 91_000, agentJournalSubmissionKey(contMessageId))
      appendLimit('turn-cont-limit', NOW + 180_000, NOW + 91_001, contTurnItemId)
      db.exec('COMMIT')

      const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
      return {
        result: readJournalSqlUsageLimitCutBounded(
          new JournalSqlStatusContext(scope),
          CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS
        ),
        ...scope.work,
        contTurnItemId
      }
    }

    const small = runScenario(2)
    expect(small.result.bounded).toBe(false)
    expect(small.result.cut).toMatchObject({
      turnItemId: small.contTurnItemId,
      chain: 1,
      resetsAt: NOW + 180_000
    })
    for (const [a, b] of [
      [runScenario(250), runScenario(2_500)],
      [runScenario(0, 250), runScenario(0, 2_500)]
    ]) {
      expect(a.result).toEqual({ bounded: true, cut: null })
      expect(b.result).toEqual({ bounded: true, cut: null })
      expect(b.rows).toBe(a.rows)
      expect(a.rows).toBeLessThanOrEqual(400)
      expect(b.decodedBytes).toBeLessThanOrEqual(a.decodedBytes + 2_048)
    }
  })
})
