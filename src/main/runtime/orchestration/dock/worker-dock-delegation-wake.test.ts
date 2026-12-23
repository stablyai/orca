import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { formatOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { OrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import type { WorkerDockSnapshot } from '../../../../shared/orchestration/dock/worker-dock'

const hostRef: { current: unknown } = { current: null }
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => hostRef.current,
  onStructuredAgentSessionHostChanged: () => () => {}
}))

const { OrchestrationDb } = await import('../db/orchestration-db')
const { readWorkerDock } = await import('./worker-dock-read')
const { subscribeWorkerDock } = await import('./worker-dock-stream')
const { workerDockElsewhereActivitySource } = await import('./worker-dock-elsewhere-activity')
const { workerDockDelegationsBackfilled, WORKER_DOCK_BACKFILL_PAGE } =
  await import('./worker-dock-delegations')
const { workerDockDelegationWake } = await import('./worker-dock-delegation-wake')

const A = testOrcaSessionId('1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d')
const B = testOrcaSessionId('3c4d5e6f-7a8b-4c9d-aebf-2a3b4c5d6e7f')
const C = testOrcaSessionId('4d5e6f7a-8b9c-4dae-bfca-3b4c5d6e7f8a')

function record(sessionId: string, name?: string): AgentSessionRecord {
  return {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId })),
    ...(name ? { conversationName: name } : {})
  }
}

function installRecords(...list: AgentSessionRecord[]): void {
  const records = new Map(list.map((entry) => [entry.sessionId, entry]))
  hostRef.current = {
    deps: {
      store: {
        getConversation: (sessionId: string) => {
          const found = records.get(sessionId)
          return found ? agentSessionConversationView(found) : null
        },
        listConversations: () => [...records.values()].map(agentSessionConversationView),
        getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] })
      }
    },
    hasSession: (sessionId: string) => records.has(sessionId)
  }
}

let db: InstanceType<typeof OrchestrationDb>
beforeEach(() => {
  vi.useFakeTimers({ now: Date.now(), toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  db = new OrchestrationDb(':memory:')
  installRecords(record(A, 'Release plan'), record(B, 'Hourly release scan'), record(C))
})
afterEach(() => {
  db.close()
  hostRef.current = null
  vi.useRealTimers()
})

const address = formatOrcaSessionAddress
const microtasks = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
}

function workerBy(creator: OrcaSessionId): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'Scan' })
  return db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: creator },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  }).dispatch.id
}

function handoff(from: string, to: string) {
  return db.insertMessage({ from, to, subject: 'Run the scan', type: 'handoff' })
}

const read = (party = address(A)) =>
  readWorkerDock(db, { party, direction: 'around', currentOnly: true })
const rows = (snapshot: WorkerDockSnapshot = read()) =>
  (snapshot.elsewhere ?? []).map((row) => [row.source, row.running])
const relations = () =>
  db.db.prepare('SELECT source, target, last_at FROM worker_dock_delegations').all()

function storedBotHandoff(id: string, from: string, ago: number, to = address(B)) {
  const at = Math.floor((Date.now() - ago) / 1000)
  db.db
    .prepare(
      `INSERT INTO messages (id, from_handle, to_handle, subject, type, created_at)
       VALUES (?, ?, ?, 'Earlier', 'handoff', datetime(?, 'unixepoch'))`
    )
    .run(id, from, to, at)
  db.db
    .prepare(
      `INSERT INTO bot_requests (message_id, root_key, to_bot_id, purpose, depth, record, created_at)
       VALUES (?, ?, 'bot-b', 'handoff', 1, '{}', datetime(?, 'unixepoch'))`
    )
    .run(id, `root_${id}`, at)
}

function deadRuntime() {
  const listeners = new Set<(pane: string) => void>()
  return {
    readAgentStatusOfPanes: () => [],
    readObservedAgentStatusPaneIdentityFn: () => null,
    getAgentStatusTerminalHandleForPaneKey: () => null,
    getTerminalProcessIncarnation: () => null,
    subscribeAgentStatusRowChanges: (listener: (pane: string) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    listeners
  }
}

describe('post-commit worker dock wake failure containment', () => {
  it('contains post-commit SQLite failures from microtask and timer wakes, preserving the handoff for recovery', async () => {
    const uncaught: unknown[] = []
    const onUncaught = (error: unknown) => uncaught.push(error)
    process.on('uncaughtException', onUncaught)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const seen: WorkerDockSnapshot[] = []
    const stopStream = subscribeWorkerDock(
      db,
      address(A),
      (value) => seen.push(value),
      undefined,
      true,
      true
    )
    const originalPrepare = db.db.prepare.bind(db.db)
    let failCommitCheck = false
    const prepareSpy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      if (failCommitCheck && sql.includes('FROM json_each(?) selected JOIN messages m')) {
        failCommitCheck = false
        throw new Error('SQLITE_BUSY: database is locked')
      }
      return originalPrepare(sql)
    })
    try {
      workerBy(B)
      await microtasks()
      expect(rows(seen.at(-1))).toEqual([])
      failCommitCheck = true
      const versionBeforeMicrotask = db.workerDockSources.version(A)
      const first = handoff(address(A), address(B))
      await microtasks()
      expect(uncaught).toEqual([])
      expect(workerDockDelegationWake(db).armed).toBe(false)
      expect(db.db.prepare('SELECT id FROM messages WHERE id = ?').get(first.id)).toEqual({
        id: first.id
      })
      expect(relations()).toEqual([expect.objectContaining({ source: A, target: B })])
      expect(db.workerDockSources.version(A)).toBeGreaterThan(versionBeforeMicrotask)
      expect(db.workerDockSources.read(A)?.open).toBe(true)
      expect(rows(seen.at(-1))).toEqual([[B, 1]])
      expect(rows()).toEqual([[B, 1]])

      // Also contain a SQLite error when flush runs from the post-transaction timer callback.
      db.db.prepare('DELETE FROM worker_dock_delegations').run()
      db.workerDockSources.invalidate(A)
      db.crewChanges.notify(new Set(['topology']))
      await microtasks()
      expect(rows(seen.at(-1))).toEqual([])
      const versionBeforeTimer = db.workerDockSources.version(A)
      failCommitCheck = true
      db.db.exec('BEGIN')
      const second = handoff(address(A), address(B))
      await microtasks()
      expect(workerDockDelegationWake(db).armed).toBe(true)
      db.db.exec('COMMIT')
      await vi.advanceTimersByTimeAsync(1000)
      await microtasks()
      expect(uncaught).toEqual([])
      expect(workerDockDelegationWake(db).armed).toBe(false)
      expect(db.db.prepare('SELECT id FROM messages WHERE id = ?').get(second.id)).toEqual({
        id: second.id
      })
      expect(db.workerDockSources.version(A)).toBeGreaterThan(versionBeforeTimer)
      expect(rows(seen.at(-1))).toEqual([[B, 1]])
      expect(rows()).toEqual([[B, 1]])
    } finally {
      prepareSpy.mockRestore()
      stopStream()
      warn.mockRestore()
      process.off('uncaughtException', onUncaught)
    }
  })

  it('contains throwing wake and stream subscribers without starving sibling streams or losing committed handoffs', async () => {
    workerBy(B)
    await microtasks()
    const uncaught: unknown[] = []
    const onUncaught = (error: unknown) => uncaught.push(error)
    process.on('uncaughtException', onUncaught)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unwatchSources = db.workerDockSources.watch(() => {
      throw new Error('source watcher failed')
    })
    // Register a throwing crew subscriber BEFORE opening streams to prove sibling streams still wake.
    const unwatchCrew = db.crewChanges.subscribe(() => {
      throw new Error('crew subscriber failed')
    })
    let shouldThrowOnStreamEmit = false
    const stopBadStream = subscribeWorkerDock(
      db,
      address(A),
      () => {
        if (shouldThrowOnStreamEmit) {
          throw new Error('stream listener failed')
        }
      },
      undefined,
      true,
      true
    )
    const seenA: WorkerDockSnapshot[] = []
    const stopGoodStream = subscribeWorkerDock(
      db,
      address(A),
      (value) => seenA.push(value),
      undefined,
      true,
      true
    )
    shouldThrowOnStreamEmit = true
    try {
      handoff(address(A), address(B))
      handoff(address(C), address(B))
      await microtasks()
      expect(uncaught).toEqual([])
      expect(db.workerDockSources.read(A)?.open).toBe(true)
      expect(db.workerDockSources.read(C)?.open).toBe(true)
      expect(seenA.at(-1)?.unavailable).toBeUndefined()
      expect(rows(seenA.at(-1))).toEqual([[B, 1]])
      expect(rows(read(address(A)))).toEqual([[B, 1]])
      expect(rows(read(address(C)))).toEqual([[B, 1]])
    } finally {
      stopGoodStream()
      stopBadStream()
      unwatchCrew()
      unwatchSources()
      warn.mockRestore()
      process.off('uncaughtException', onUncaught)
    }
  })

  it('contains transaction-state probe errors in flush without spinning', async () => {
    const uncaught: unknown[] = []
    const onUncaught = (error: unknown) => uncaught.push(error)
    process.on('uncaughtException', onUncaught)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      handoff(address(A), address(B))
      Object.defineProperty(db.db, 'isTransaction', {
        configurable: true,
        get() {
          throw new Error('database is not open')
        }
      })
      await microtasks()
      expect(uncaught).toEqual([])
      expect(workerDockDelegationWake(db).armed).toBe(false)
    } finally {
      Reflect.deleteProperty(db.db, 'isTransaction')
      warn.mockRestore()
      process.off('uncaughtException', onUncaught)
    }
  })

  it('skips sibling listeners unsubscribed mid-notification without leaking timers or watchers', async () => {
    workerBy(B)
    await microtasks()
    const timersBefore = vi.getTimerCount()
    const runtime = deadRuntime()
    const removedSnapshots: WorkerDockSnapshot[] = []
    let stopRemoved: (() => void) | undefined
    let unsubscribeMidPublish = false
    let unsubscribed = false
    const stopFirst = subscribeWorkerDock(
      db,
      address(A),
      () => {
        if (unsubscribeMidPublish) {
          unsubscribed = true
          stopRemoved?.()
          stopFirst()
        }
      },
      undefined,
      true,
      true,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a stand-in pane-status runtime with only the members the activity refresh reads.
      workerDockElsewhereActivitySource(db, A, runtime as never)
    )
    stopRemoved = subscribeWorkerDock(
      db,
      address(A),
      (value) => removedSnapshots.push(value),
      undefined,
      true,
      true,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a stand-in pane-status runtime with only the members the activity refresh reads.
      workerDockElsewhereActivitySource(db, A, runtime as never)
    )
    const before = removedSnapshots.length
    unsubscribeMidPublish = true
    handoff(address(A), address(B))
    await microtasks()
    expect(unsubscribed).toBe(true)
    expect(removedSnapshots).toHaveLength(before)
    expect(runtime.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(timersBefore)
  })

  it('cleans up timers if initial stream read fails after activity refresh arms expiry', async () => {
    const timersBefore = vi.getTimerCount()
    const originalPrepare = db.db.prepare.bind(db.db)
    const prepareSpy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('FROM worker_dock_facts')) {
        throw new Error('SQLITE_BUSY: database is locked')
      }
      return originalPrepare(sql)
    })
    try {
      expect(() =>
        subscribeWorkerDock(
          db,
          address(A),
          () => {},
          {
            refresh: () => Date.now() + 50,
            subscribe: () => () => {}
          },
          true,
          true
        )
      ).toThrow('SQLITE_BUSY')
      expect(vi.getTimerCount()).toBe(timersBefore)
      await expect(vi.advanceTimersByTimeAsync(1000)).resolves.not.toThrow()
    } finally {
      prepareSpy.mockRestore()
    }
  })

  it('contains SQLite and subscriber errors during backfill timer and inline page-1 wake so later reads recover', async () => {
    db.db.prepare('DELETE FROM worker_dock_delegation_backfill_scan').run()
    workerBy(B)
    // Two pages: page 1 backfills A, page 2 backfills C.
    storedBotHandoff('msg_page2_c', address(C), 60 * 60_000)
    for (let i = 0; i < WORKER_DOCK_BACKFILL_PAGE; i++) {
      storedBotHandoff(`msg_page1_a_${i}`, address(A), 60 * 60_000)
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unwatchSources = db.workerDockSources.watch(() => {
      throw new Error('backfill source watcher failed')
    })
    const unwatchCrew = db.crewChanges.subscribe(() => {
      throw new Error('backfill crew subscriber failed')
    })
    const originalPrepare = db.db.prepare.bind(db.db)
    let failBackfillPage = true
    const prepareSpy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      if (failBackfillPage && sql.includes('FROM bot_requests')) {
        failBackfillPage = false
        throw new Error('SQLITE_BUSY: database is locked')
      }
      return originalPrepare(sql)
    })
    try {
      // Backfill timer hits SQLite error on page 1: contained, does not spin.
      workerDockDelegationWake(db).requestBackfill()
      await expect(vi.advanceTimersToNextTimerAsync()).resolves.not.toThrow()
      expect(workerDockDelegationWake(db).armed).toBe(false)
      expect(workerDockDelegationsBackfilled(db)).toBe(false)

      // Subsequent current read runs page 1 inline despite throwing subscribers and schedules page 2.
      expect(rows(read(address(A)))).toEqual([[B, 1]])
      expect(db.workerDockSources.read(A)?.open).toBe(true)
      expect(workerDockDelegationsBackfilled(db)).toBe(false)
      expect(workerDockDelegationWake(db).armed).toBe(true)

      // Page 2 finishes on the next timer turn despite throwing subscribers.
      await expect(vi.advanceTimersToNextTimerAsync()).resolves.not.toThrow()
      expect(workerDockDelegationsBackfilled(db)).toBe(true)
      expect(db.workerDockSources.read(C)?.open).toBe(true)
      expect(rows(read(address(C)))).toEqual([[B, 1]])
    } finally {
      prepareSpy.mockRestore()
      unwatchCrew()
      unwatchSources()
      warn.mockRestore()
    }
  })
})
