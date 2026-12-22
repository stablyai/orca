import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { journalDomainDatabasePath } from '../../native-chat/agent-session-journal/database/journal-host-database'
import { JournalSqlDatabase } from '../../native-chat/agent-session-journal/database/journal-sql-database'
import { AgentSessionJournal } from '../../native-chat/agent-session-journal/journal-store'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../../native-chat/agent-session-journal/journal-sql-worker-bundle.test-fixture'
import Database from '../../sqlite/sync-database'
import { assemblePRRefreshFoundOutcome } from '../client/lookup/pr-refresh-outcome-assembly'
import { mapRestPullRequest } from '../client/lookup/pull-request-lookup-data'
import type { PRRefreshOutcomeObserver } from '../pull-requests/refresh/pr-refresh-event-publisher'
import { deliverPendingPullRequestEvents } from './pr-event-delivery'
import { PRWatchService } from './pr-watch-service'
import { prWatchStorage } from './pr-watch-storage-client'
import type { PRWatchStorage } from './pr-watch-storage'
import { insertPRChatAction } from './pr-watch-tables'
import { prWatchCandidate, type PRWatchWorkspace } from './pr-watch-types'

const refresh = vi.hoisted(() => {
  const state: {
    observe?: PRRefreshOutcomeObserver
    schedule: ReturnType<typeof vi.fn>
    cancel: ReturnType<typeof vi.fn>
  } = {
    schedule: vi.fn(),
    cancel: vi.fn()
  }
  return state
})
vi.mock('../pull-requests/refresh/pr-refresh-coordinator', () => ({
  addPRRefreshOutcomeObserver: (observer: PRRefreshOutcomeObserver) => {
    refresh.observe = observer
    return () => {
      refresh.observe = undefined
    }
  },
  setPRWatchJobHooks: () => {},
  schedulePRWatchRead: refresh.schedule,
  cancelPRWatchRead: refresh.cancel
}))

function openWatchDatabase(root: string) {
  return JournalSqlDatabase.open(root, {
    writerPath: journalSqlWorkerPath(),
    readerPath: journalSqlReaderPath(),
    onMaintenanceError: (error) => {
      throw error
    }
  })
}

it('delivers an observed unmerged close once to an earlier owner and keeps failed delivery owed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-pr-close-'))
  const domain = await openWatchDatabase(root)
  const database = prWatchStorage(domain)
  const workspace: PRWatchWorkspace = {
    repoId: 'repo',
    repoPath: root,
    checkoutPath: root,
    repoKind: 'git',
    branch: 'feature',
    connectionId: null
  }
  const closedAt = '2026-12-21T14:57:34Z'
  const eventAt = Date.parse(closedAt)
  const pr = { owner: 'stablyai', repo: 'orca', number: 42 }
  const service = new PRWatchService({
    database,
    chatExists: () => true,
    chatWorkspace: async () => workspace,
    openJournal: () => null,
    chatFence: () => 1,
    logger: { warn: vi.fn() },
    now: () => eventAt + 2_000
  })
  try {
    const db = new Database(journalDomainDatabasePath(root))
    try {
      for (const [chatId, observedAt] of [
        ['origin', eventAt - 1_000],
        ['later', eventAt + 1_000]
      ] as const) {
        insertPRChatAction(db, {
          ...pr,
          forgeHost: 'github.com',
          chatId,
          anchor: { itemId: 'action', revision: 1 },
          kind: 'opened',
          headSha: null,
          observedAt
        })
      }
    } finally {
      db.close()
    }
    await service.start()
    const observe = (number: number, closure: string, mergedAt: string | null = null) => {
      const outcome = assemblePRRefreshFoundOutcome({
        data: mapRestPullRequest({
          title: 'Example',
          number,
          state: 'closed',
          closed_at: closure,
          merged_at: mergedAt
        }),
        dataRepo: pr,
        dataHeadRepo: null,
        mergeable: 'UNKNOWN',
        stack: undefined,
        stackMergeMetadata: undefined,
        confirmedContainedHeadOid: null,
        headDivergedFromMergedPRAtOid: null,
        conflictSummary: undefined
      })
      refresh.observe!(prWatchCandidate(workspace, number), outcome, [])
    }
    observe(43, closedAt)
    observe(42, '2026-12-21T14:57:30Z')
    observe(42, '2026-12-21T14:57:33Z', '2026-12-21T14:57:33Z')
    observe(42, closedAt)
    await vi.waitFor(async () => {
      expect(await database.read({ kind: 'owed-chats' })).toEqual(['origin'])
      expect(await database.read({ kind: 'oldest-delivery', chatId: 'origin' })).toMatchObject({
        verdict: 'closed-unmerged',
        completedAt: eventAt
      })
    })

    const journal = await AgentSessionJournal.open({
      database: domain,
      identity: {
        sessionId: 'origin',
        workspaceId: 'workspace',
        hostId: 'host',
        agent: 'codex',
        providerHandle: null
      }
    })
    try {
      const input = { database, journal, sessionId: 'origin', fence: 1 }
      const itemId = agentJournalItemKey({
        provider: 'orca',
        clientMessageId: 'pr-closed:github.com/stablyai/orca#42:1797865054000'
      })
      vi.spyOn(journal, 'appendItem').mockRejectedValueOnce(new Error('journal unavailable'))
      await expect(deliverPendingPullRequestEvents(input)).rejects.toThrow('journal unavailable')
      expect(await database.read({ kind: 'owed-chats' })).toEqual(['origin'])
      expect(await journal.reads.hasRecordedItem(itemId)).toBe(false)
      await deliverPendingPullRequestEvents(input)
      expect(await journal.reads.hasRecordedItem(itemId)).toBe(true)
      expect(
        await database.write({
          kind: 'closed-unmerged',
          prKey: 'github.com/stablyai/orca#42',
          closedAt: eventAt
        })
      ).toEqual([])
      await deliverPendingPullRequestEvents(input)
      expect(await database.read({ kind: 'owed-chats' })).toEqual([])
    } finally {
      await journal.close()
    }
  } finally {
    service.stop()
    await domain.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it('preserves saved CI data on upgrade and delivers old and new CI lines alongside a close', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-pr-close-upgrade-'))
  const path = journalDomainDatabasePath(root)
  const prKey = 'github.com/stablyai/orca#42'
  const identity = {
    sessionId: 'origin',
    workspaceId: 'workspace',
    hostId: 'host',
    agent: 'codex' as const,
    providerHandle: null
  }
  const check = (headSha: string, conclusion: string, observedAt: number) => ({
    kind: 'head' as const,
    read: {
      prKey,
      headSha,
      rollup: [
        { __typename: 'CheckRun', name: 'build', databaseId: 1, status: 'COMPLETED', conclusion }
      ],
      isCurrentHead: true,
      observedAt
    }
  })
  const ciId = (headSha: string) =>
    agentJournalItemKey({ provider: 'orca', clientMessageId: `pr-event:${prKey}:${headSha}:1` })
  const first = 'a'.repeat(40)
  const second = 'b'.repeat(40)
  const third = 'c'.repeat(40)
  const snapshot = (db: Database) => ({
    version: db.pragma('user_version', { simple: true }),
    actions: db.prepare('SELECT * FROM pr_chat_actions').all(),
    checks: db.prepare('SELECT * FROM pr_check_events ORDER BY id').all(),
    contexts: db
      .prepare('SELECT * FROM pr_check_contexts ORDER BY pr_key, head_sha, context')
      .all(),
    deliveries: db.prepare('SELECT * FROM pr_event_deliveries ORDER BY event_id').all()
  })
  let domain: JournalSqlDatabase | undefined
  try {
    domain = await openWatchDatabase(root)
    const seed = new Database(path)
    try {
      insertPRChatAction(seed, {
        chatId: 'origin',
        anchor: { itemId: 'action', revision: 1 },
        forgeHost: 'github.com',
        owner: 'stablyai',
        repo: 'orca',
        number: 42,
        kind: 'opened',
        headSha: first,
        observedAt: 100
      })
    } finally {
      seed.close()
    }
    const initial = prWatchStorage(domain)
    await initial.write(check(first, 'SUCCESS', 200))
    const firstJournal = await AgentSessionJournal.open({ database: domain, identity })
    try {
      await deliverPendingPullRequestEvents({
        database: initial,
        journal: firstJournal,
        sessionId: 'origin',
        fence: 1
      })
      expect(await firstJournal.reads.hasRecordedItem(ciId(first))).toBe(true)
    } finally {
      await firstJournal.close()
    }
    await initial.write(check(second, 'FAILURE', 300))
    await domain.close()

    // Recreate the previous schema on the temporary fixture, with its CI history and queue intact.
    const legacy = new Database(path)
    const before = (() => {
      try {
        legacy.exec('DROP TABLE pr_close_deliveries')
        return snapshot(legacy)
      } finally {
        legacy.close()
      }
    })()
    expect(before.deliveries.map(({ state }) => state)).toEqual(['delivered', 'pending'])
    domain = await openWatchDatabase(root)
    const upgraded = new Database(path, { readonly: true })
    try {
      expect(snapshot(upgraded)).toEqual(before)
    } finally {
      upgraded.close()
    }

    const database = prWatchStorage(domain)
    const journal = await AgentSessionJournal.open({ database: domain, identity })
    try {
      expect(await journal.reads.itemBody(ciId(first))).toMatchObject({
        tone: 'success',
        text: 'CI green on orca#42 at aaaaaaa'
      })
      await database.write(check(third, 'SUCCESS', 400))
      await database.write({ kind: 'closed-unmerged', prKey, closedAt: 500 })
      expect(await database.read({ kind: 'oldest-delivery', chatId: 'origin' })).toMatchObject({
        verdict: 'failure',
        headSha: second
      })
      await deliverPendingPullRequestEvents({ database, journal, sessionId: 'origin', fence: 1 })
      expect(await journal.reads.itemBody(ciId(second))).toMatchObject({
        tone: 'failure',
        text: 'CI failing on orca#42 at bbbbbbb'
      })
      expect(await journal.reads.itemBody(ciId(third))).toMatchObject({
        tone: 'success',
        text: 'CI green on orca#42 at ccccccc'
      })
      expect(await database.read({ kind: 'owed-chats' })).toEqual([])
    } finally {
      await journal.close()
    }
  } finally {
    await domain?.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it('sweeps close-only chat rows left by a rollback without treating delivered rows as owed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-pr-close-rollback-'))
  let domain: JournalSqlDatabase | undefined
  try {
    domain = await openWatchDatabase(root)
    const db = new Database(journalDomainDatabasePath(root))
    try {
      // The old build removed the deleted chats' legacy rows and ignored this table.
      db.exec(`INSERT INTO pr_close_deliveries (chat_id, pr_key, closed_at, item_id) VALUES
        ('deleted-pending', 'github.com/stablyai/orca#42', 500, NULL),
        ('deleted-delivered', 'github.com/stablyai/orca#42', 500, 'notice'),
        ('live-pending', 'github.com/stablyai/orca#42', 500, NULL),
        ('live-delivered', 'github.com/stablyai/orca#42', 500, 'notice');`)
      const database = prWatchStorage(domain)
      const service = new PRWatchService({
        database,
        chatExists: (chatId) => chatId.startsWith('live-'),
        chatWorkspace: async () => null,
        openJournal: () => null,
        chatFence: () => 1,
        logger: { warn: vi.fn() }
      })
      try {
        await service.start()
        expect(
          db.prepare('SELECT chat_id FROM pr_close_deliveries ORDER BY chat_id').all()
        ).toEqual([{ chat_id: 'live-delivered' }, { chat_id: 'live-pending' }])
        expect(await database.read({ kind: 'owed-chats' })).toEqual(['live-pending'])
      } finally {
        service.stop()
      }
    } finally {
      db.close()
    }
  } finally {
    await domain?.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it.each([
  { scenario: 'SQLite rejects the close and the watch retries it', mode: 'retry' },
  { scenario: 'SQLite rejects cleanup and the watch retries it', mode: 'sweep-retry' },
  {
    scenario: 'SQLite rejects CI and the watch retries the closed observation',
    mode: 'head-retry'
  },
  { scenario: 'cleanup crosses the watch deadline', mode: 'expiry' },
  { scenario: 'SQLite rejects the first close write after expiry', mode: 'expiry-failure' },
  { scenario: 'the host stops just after saving the close', mode: 'stop' },
  { scenario: 'a newer watch settles during closure persistence', mode: 'renewal' },
  {
    scenario: 'a newer settlement commits before the host sees its acknowledgement',
    mode: 'queued-renewal'
  }
])('preserves accepted CI when $scenario', async ({ mode }) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-pr-close-write-failure-'))
  const domain = await openWatchDatabase(root)
  const storage = prWatchStorage(domain)
  let stoppedAfterClose = false
  let renewal: Promise<void> | undefined
  const acknowledgeSettlement = Promise.withResolvers<void>()
  const renews = mode === 'renewal' || mode === 'queued-renewal'
  const prKey = 'github.com/stablyai/orca#42'
  const movedHead = 'b'.repeat(40)
  const database: PRWatchStorage =
    mode === 'stop' || renews
      ? {
          ...storage,
          async write(operation) {
            const write = storage.write(operation)
            if (operation.kind === 'closed-unmerged') {
              if (mode === 'stop') {
                await write
                service.stop()
                stoppedAfterClose = true
              } else {
                const anchor = { itemId: 'renewed-action', revision: 1 }
                const observedAt = eventAt + 1_000
                renewal = service['settleActions'](
                  {
                    chatId: 'renewed',
                    anchor,
                    obligations: [],
                    attempts: 0,
                    finishedAt: observedAt,
                    resolveDeadlineAt: now,
                    verifyDeadlineAt: now
                  },
                  [],
                  [
                    {
                      action: {
                        ...pr,
                        forgeHost: 'github.com',
                        chatId: 'renewed',
                        anchor,
                        kind: 'pushed',
                        headSha: movedHead,
                        observedAt
                      },
                      candidate: prWatchCandidate(workspace, pr.number),
                      movedAt: observedAt
                    }
                  ]
                )
                if (mode === 'renewal') {
                  await renewal
                }
              }
            }
            const result = await write
            if (mode === 'queued-renewal' && operation.kind === 'settle') {
              await acknowledgeSettlement.promise
            }
            if (mode === 'queued-renewal' && operation.kind === 'delete-moved') {
              acknowledgeSettlement.resolve()
              await renewal
            }
            return result
          }
        }
      : storage
  const db = new Database(journalDomainDatabasePath(root))
  const closedAt = '2026-12-21T14:57:34Z'
  const eventAt = Date.parse(closedAt)
  const expiresAt = eventAt - 1_000 + 14 * 24 * 60 * 60_000
  const expiresDuringSweep = mode === 'expiry' || mode === 'expiry-failure'
  let now = eventAt + 2_000
  const pr = { owner: 'stablyai', repo: 'orca', number: 42 }
  const workspace: PRWatchWorkspace = {
    repoId: 'repo',
    repoPath: root,
    checkoutPath: root,
    repoKind: 'git',
    branch: 'feature',
    connectionId: null
  }
  const headSha = 'a'.repeat(40)
  const journal = await AgentSessionJournal.open({
    database: domain,
    identity: {
      sessionId: 'origin',
      workspaceId: 'workspace',
      hostId: 'host',
      agent: 'codex',
      providerHandle: null
    }
  })
  const warn = vi.fn()
  const service = new PRWatchService({
    database,
    chatExists: (chatId) => {
      if (expiresDuringSweep && now >= expiresAt - 1) {
        now = expiresAt
        return chatId !== 'deleted'
      }
      if (mode === 'sweep-retry' && now >= eventAt + 62_000) {
        return chatId !== 'deleted'
      }
      return true
    },
    chatWorkspace: async () => workspace,
    openJournal: () => (mode === 'stop' || mode === 'expiry-failure' ? null : journal),
    chatFence: () => 1,
    logger: { warn },
    now: () => now
  })
  try {
    const action = {
      ...pr,
      forgeHost: 'github.com',
      chatId: 'origin',
      anchor: { itemId: 'action', revision: 1 },
      kind: 'opened' as const,
      headSha,
      observedAt: eventAt - 1_000
    }
    insertPRChatAction(db, action)
    if (expiresDuringSweep || mode === 'sweep-retry') {
      insertPRChatAction(db, { ...action, chatId: 'deleted' })
    }
    if (mode === 'retry' || mode === 'head-retry' || mode === 'expiry-failure') {
      const table = mode === 'head-retry' ? 'pr_check_events' : 'pr_close_deliveries'
      db.exec(`CREATE TABLE close_write_failure_fixture (active INTEGER);
      INSERT INTO close_write_failure_fixture VALUES (1);
      CREATE TRIGGER reject_write_fixture BEFORE INSERT ON ${table}
      WHEN EXISTS (SELECT 1 FROM close_write_failure_fixture WHERE active = 1)
      BEGIN SELECT RAISE(ABORT, 'fixture write failed'); END;`)
    }
    if (mode === 'sweep-retry') {
      db.exec(`CREATE TABLE close_write_failure_fixture (active INTEGER);
        INSERT INTO close_write_failure_fixture VALUES (1);
        CREATE TRIGGER reject_sweep_fixture BEFORE DELETE ON pr_chat_actions
        WHEN EXISTS (SELECT 1 FROM close_write_failure_fixture WHERE active = 1)
        BEGIN SELECT RAISE(ABORT, 'fixture sweep failed'); END;`)
    }
    await service.start()
    refresh.schedule.mockClear()
    refresh.cancel.mockClear()
    const observe = () =>
      refresh.observe!(
        prWatchCandidate(workspace, pr.number),
        assemblePRRefreshFoundOutcome({
          data: {
            number: pr.number,
            title: 'Example',
            url: '',
            state: 'CLOSED',
            updatedAt: closedAt,
            closedAt,
            headRefOid: headSha,
            mergeable: 'UNKNOWN',
            checksUnavailable: false,
            statusCheckRollup: [
              {
                __typename: 'CheckRun',
                name: 'build',
                databaseId: 1,
                status: 'COMPLETED',
                conclusion: 'SUCCESS'
              }
            ]
          },
          dataRepo: pr,
          dataHeadRepo: null,
          mergeable: 'UNKNOWN',
          stack: undefined,
          stackMergeMetadata: undefined,
          confirmedContainedHeadOid: null,
          headDivergedFromMergedPRAtOid: null,
          conflictSummary: undefined
        }),
        []
      )
    const ciId = agentJournalItemKey({
      provider: 'orca',
      clientMessageId: `pr-event:github.com/stablyai/orca#42:${headSha}:1`
    })
    const closeId = agentJournalItemKey({
      provider: 'orca',
      clientMessageId: `pr-closed:github.com/stablyai/orca#42:${eventAt}`
    })
    if (expiresDuringSweep) {
      now = expiresAt - 1
      observe()
      if (mode === 'expiry-failure') {
        await vi.waitFor(() => expect(warn).toHaveBeenCalled())
        expect(await database.read({ kind: 'oldest-delivery', chatId: 'origin' })).toMatchObject({
          verdict: 'success',
          headSha
        })
        expect(db.prepare('SELECT chat_id FROM pr_close_deliveries').all()).toEqual([])
      } else {
        await vi.waitFor(async () => expect(await journal.reads.hasRecordedItem(ciId)).toBe(true))
        await vi.waitFor(async () =>
          expect(await journal.reads.hasRecordedItem(closeId)).toBe(true)
        )
        expect(db.prepare('SELECT chat_id FROM pr_close_deliveries').all()).toEqual([
          { chat_id: 'origin' }
        ])
      }
      expect(now).toBe(expiresAt)
      expect(db.prepare('SELECT chat_id FROM pr_event_deliveries').all()).toEqual([
        { chat_id: 'origin' }
      ])
      expect(refresh.schedule).not.toHaveBeenCalled()
      return
    }
    if (mode === 'sweep-retry') {
      now += 60_000
    }
    const retryAt = now + 60_000
    observe()
    if (renews) {
      await service['inOrder'](prKey, async () => {})
      acknowledgeSettlement.resolve()
      await renewal
      expect(refresh.schedule).toHaveBeenCalledTimes(1)
      expect(refresh.cancel).not.toHaveBeenCalled()
      expect(await database.read({ kind: 'heads', prKey })).toEqual([
        expect.objectContaining({ headSha: movedHead, movedAt: eventAt + 1_000 })
      ])
      expect(db.prepare('SELECT chat_id FROM pr_close_deliveries').all()).toEqual([
        { chat_id: 'origin' }
      ])
      return
    }
    if (mode === 'stop') {
      await vi.waitFor(() => expect(stoppedAfterClose).toBe(true))
      expect(db.prepare('SELECT chat_id FROM pr_close_deliveries').all()).toEqual([
        { chat_id: 'origin' }
      ])
      expect(await database.read({ kind: 'oldest-delivery', chatId: 'origin' })).toMatchObject({
        verdict: 'success',
        headSha
      })
      return
    }
    await vi.waitFor(() => expect(warn).toHaveBeenCalled())
    if (mode === 'head-retry' || mode === 'sweep-retry') {
      expect(await journal.reads.hasRecordedItem(ciId)).toBe(false)
      expect(db.prepare('SELECT id FROM pr_close_deliveries').all()).toEqual([])
      expect(refresh.schedule).toHaveBeenCalledTimes(1)
    } else {
      await vi.waitFor(async () => expect(await journal.reads.hasRecordedItem(ciId)).toBe(true))
    }
    expect(await journal.reads.hasRecordedItem(closeId)).toBe(false)
    db.prepare('UPDATE close_write_failure_fixture SET active = 0').run()
    if (mode === 'sweep-retry') {
      now = retryAt
    }
    observe()
    await vi.waitFor(async () => {
      expect(await journal.reads.hasRecordedItem(closeId), JSON.stringify(warn.mock.calls)).toBe(
        true
      )
    })
    expect(await journal.reads.hasRecordedItem(ciId)).toBe(true)
    expect(db.prepare('SELECT occurrence FROM pr_check_events').all()).toEqual([{ occurrence: 1 }])
    expect(refresh.schedule.mock.calls).toEqual([
      [
        { prKey: 'github.com/stablyai/orca#42' },
        expect.objectContaining({ linkedPRNumber: 42 }),
        retryAt
      ]
    ])
  } finally {
    acknowledgeSettlement.resolve()
    service.stop()
    db.close()
    await journal.close()
    await domain.close()
    rmSync(root, { recursive: true, force: true })
  }
})
