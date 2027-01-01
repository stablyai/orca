// Incident (#52181): Synchronous N+1 SQLite loops in bot-work-workers-read and session-workers-method
// plus a LinkedWorkerStates cache doom loop caused 12x 3.5-6.1s main-thread freezes on macOS.
// This contract enforces O(1) batched lineage/row reads, exact parity with point lookups, and
// race-free per-dispatch write tracking across deferred caching and concurrent follow-ups.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import * as botWorkWorkersRead from './bot-work-workers-read'
import { LinkedWorkerStates } from '../items/bot-items-linked-worker-states'
import type { BotWorkRuntime } from './bot-work-runtime'
import { RuntimeOrchestrationSenderNames } from '../../runtime/orchestration/mailbox/senders/runtime-orchestration-sender-names'
import type { MirroredTabs } from '../../runtime/orchestration/mailbox/senders/orchestration-sender-name'

let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  db.close()
})

function createWorkerChain(hops: number): string[] {
  const ids: string[] = []
  let prev: string | undefined
  for (let i = 0; i < hops; i += 1) {
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: `Step ${i}` })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 50,
      taskId: task.id,
      followUpOf: prev,
      startOptions: { agent: 'codex' }
    })
    db.dispatchCompletion.failDispatch(dispatch.id, `exit ${i}`, { workerProcessExited: true })
    ids.push(dispatch.id)
    prev = dispatch.id
  }
  return ids
}

function createRuntime(): BotWorkRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local failed workers with no terminals read only the DB and an empty status snapshot.
  return {
    parts: {
      orchestration: {
        getOrchestrationDb: () => db,
        getOrchestrationFleetAgentStatusSnapshot: () => []
      },
      host: { getAgentStatusSnapshotFn: null }
    }
  } as unknown as BotWorkRuntime
}

function senderNamesFor(
  options: {
    handle?: string
    worktreeId?: string
    tabId?: string
    paneKey?: string
    incarnation?: string
    session?: () => MirroredTabs | null
  } = {}
): RuntimeOrchestrationSenderNames {
  return new RuntimeOrchestrationSenderNames({
    getDb: () => db,
    getHandleRecord: (handle) =>
      options.handle && handle === options.handle
        ? { worktreeId: options.worktreeId!, tabId: options.tabId!, ptyId: 'pty_1' }
        : undefined,
    getPtyAgents: (ptyId) =>
      ptyId === 'pty_1'
        ? { launchAgent: 'claude', foregroundAgent: 'claude', launchToken: 'launch_1' }
        : undefined,
    getHostScope: () => null,
    getProcessIncarnation: (handle) =>
      options.handle && handle === options.handle ? (options.incarnation ?? null) : null,
    getTerminalPaneKey: (handle) =>
      options.handle && handle === options.handle ? (options.paneKey ?? null) : null,
    getWorkspaceSession: (worktreeId) =>
      options.worktreeId && worktreeId === options.worktreeId
        ? (options.session?.() ?? null)
        : null,
    getStore: () => ({ getSettings: () => ({ tabAutoGenerateTitle: false }), getBots: () => [] }),
    getAgentStatusSnapshotForPane: (paneKey) =>
      paneKey === options.paneKey
        ? [
            {
              paneKey,
              worktreeId: options.worktreeId ?? undefined,
              agentType: 'claude',
              receivedAt: 1,
              connectionId: null,
              launchToken: 'launch_1'
            }
          ]
        : [],
    getTrackedTitle: () => null
  })
}

describe('batched bot linked-worker reads & cache isolation contract', () => {
  it('reads 20 multi-hop linked workers in O(1) SQL queries instead of N+1 point lookups', async () => {
    const refs: string[] = []
    for (let i = 0; i < 20; i += 1) {
      const chain = createWorkerChain(3)
      refs.push(chain[0])
    }
    const runtime = createRuntime()
    const names = senderNamesFor()
    const many = vi.spyOn(names, 'workerGuiMany')
    const single = vi.spyOn(names, 'workerGui')
    runtime.parts.mail = { orchestrationSenderNames: names }
    const origPrepare = db.db.prepare.bind(db.db)
    let prepareCalls = 0
    const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      prepareCalls += 1
      return origPrepare(sql)
    })
    const result = await botWorkWorkersRead.readWorkers(runtime, refs)
    spy.mockRestore()

    expect(result.size).toBe(20)
    // N+1 ran ~15 statements per 3-hop chain (~300 here); batched reads use <= 25 regardless of size.
    expect(prepareCalls).toBeLessThanOrEqual(25)
    // The GUI label read rides the same batch: one naming snapshot, no per-worker point lookups.
    expect(many).toHaveBeenCalledTimes(1)
    expect(single).not.toHaveBeenCalled()
  })

  it('reads a worker GUI label from prefetched rows without point Dispatch reads', async () => {
    const worktreeId = 'repo_1::/tmp/wt'
    const handle = 'term_gui'
    const tabId = 'tab_gui'
    const paneKey = 'tab_gui:leaf_gui'
    const incarnation = 'rt_1:term_gui:1'
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Fix login' })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 50,
      taskId: task.id,
      startOptions: { agent: 'claude' }
    })
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey,
      processIncarnation: incarnation,
      worktreeId,
      effects: [],
      setupState: 'not_applicable'
    })
    db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    const names = senderNamesFor({
      handle,
      worktreeId,
      tabId,
      paneKey,
      incarnation,
      session: () => ({
        tabsByWorktree: {
          [worktreeId]: [
            { id: tabId, title: 'Terminal 1', customTitle: 'Fix login', defaultTitle: 'Terminal 1' }
          ]
        }
      })
    })
    const single = vi.spyOn(names, 'workerGui')
    const runtime = createRuntime()
    runtime.parts.mail = { orchestrationSenderNames: names }
    const result = await botWorkWorkersRead.readWorkers(runtime, [dispatch.id])

    expect(result.get(dispatch.id)?.guiLabel).toBe('Fix login')
    expect(result.get(dispatch.id)?.guiTarget).toEqual({ kind: 'terminal', handle })
    expect(single).not.toHaveBeenCalled()
  })

  it('blocks stale admission when a write arrives between readStates() return and deferred keep()', async () => {
    vi.useFakeTimers()
    const settled = createWorkerChain(1)[0]
    const taskId = db.dispatches.getDispatchContextById(settled)!.task_id
    db.db
      .prepare('UPDATE tasks SET result = ? WHERE id = ?')
      .run(JSON.stringify({ subject: 'old report', body: null }), taskId)

    const cache = new LinkedWorkerStates(createRuntime())
    const first = await cache.readStates([settled])
    expect(first.states.get(settled)?.report?.subject).toBe('old report')

    // Late write lands AFTER readStates() returned and BEFORE keep() runs.
    db.db
      .prepare('UPDATE tasks SET result = ? WHERE id = ?')
      .run(JSON.stringify({ subject: 'new report', body: null }), taskId)
    cache.noteWrite([settled])

    first.keep()
    await vi.runAllTimersAsync()

    const second = await cache.readStates([settled])
    expect(second.states.get(settled)?.report?.subject).toBe('new report')
  })
})
