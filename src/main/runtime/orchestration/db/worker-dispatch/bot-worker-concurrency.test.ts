import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { OrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { OrchestrationError } from '../../orchestration-error'
import { SCHEMA_VERSION } from '../contract-constants'
import { OrchestrationDb } from '../orchestration-db'
import { recordRemoteDispatchState } from '../remote-owned/remote-dispatch-records'
import { openRemoteRunLink } from '../remote-owned/remote-run-links'
import { recordRemoteStart, reserveRemotePlacement } from '../remote-owned/remote-placements'
import {
  BOT_WORKER_LIMIT_REACHED_CODE,
  countOccupiedBotWorkerSlots,
  type BotWorkerConcurrencyPolicy
} from './bot-worker-concurrency'

type Harness = {
  db: OrchestrationDb
  dir: string
  path: string
}

const harnesses: Harness[] = []

function openDb(existingPath?: string): Harness {
  const dir = existingPath ? '' : mkdtempSync(join(tmpdir(), 'orca-bot-worker-limit-'))
  const path = existingPath ?? join(dir, 'orchestration.db')
  const db = new OrchestrationDb(path)
  const harness = { db, dir, path }
  harnesses.push(harness)
  return harness
}

function createTestRun(
  db: OrchestrationDb,
  objective: string,
  coordinatorOrcaSessionId?: OrcaSessionId
) {
  return db.createRun({
    objective,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: coordinatorOrcaSessionId ?? null
  })
}

function defaultStartOptions() {
  return {
    worktree: 'new',
    mode: { kind: 'structured-chat' as const },
    resolvedWorktreeId: null,
    name: null,
    repo: null,
    baseBranch: null,
    terminal: null,
    agent: 'codex',
    launch: {
      agent: 'codex',
      mode: { kind: 'structured-chat' as const },
      source: 'default' as const
    },
    timeoutMs: 60_000,
    setup: 'run' as const,
    setupSource: 'orchestration_default' as const
  }
}

const DEFAULT_CHAT_SESSION = testOrcaSessionId('00000000-0000-4000-8000-0000000000aa')
const TEST_HOST_SCOPE = '{"kind":"local"}'

function startWorker(
  db: OrchestrationDb,
  args: {
    runId: string
    spec: string
    botConcurrency?: BotWorkerConcurrencyPolicy
    creator?: Parameters<OrchestrationDb['createStartingWorkerDispatch']>[0]['creator']
    followUpOf?: string
    retainedChat?: Parameters<OrchestrationDb['createStartingWorkerDispatch']>[0]['retainedChat']
    mutationReceipt?: Parameters<
      OrchestrationDb['createStartingWorkerDispatch']
    >[0]['mutationReceipt']
  }
) {
  return db.createStartingWorkerDispatch({
    taskRunId: args.runId,
    taskSpec: args.spec,
    creator: args.creator ?? { kind: 'session', orcaSessionId: DEFAULT_CHAT_SESSION },
    maxDepth: 2,
    startOptions: defaultStartOptions(),
    runtimeEpoch: 'epoch-1',
    botConcurrency: args.botConcurrency,
    followUpOf: args.followUpOf,
    retainedChat: args.retainedChat,
    mutationReceipt: args.mutationReceipt
  })
}

function attachAndSettleWorker(
  db: OrchestrationDb,
  dispatchId: string,
  taskId: string,
  args: {
    handle: string
    paneKey: string
    processIncarnation: string
    releaseState: 'retained' | 'released'
  }
) {
  db.recordCreatedWorkerTerminalCustody({
    dispatchId,
    handle: args.handle,
    paneKey: args.paneKey,
    processIncarnation: args.processIncarnation,
    hostScope: TEST_HOST_SCOPE,
    worktreeId: 'wt-1'
  })
  db.markWorkerDispatchReady(dispatchId)
  db.settleWorkerReport({
    taskId,
    dispatchId,
    outcome: 'succeeded',
    result: 'done'
  })
  if (args.releaseState === 'released') {
    const resource = db.getWorkerTerminalResourceByOwner(dispatchId)
    if (!resource) {
      throw new Error(`Expected worker terminal resource for ${dispatchId}`)
    }
    const req = db.requestWorkerTerminalRelease(dispatchId)
    expect(req.disposition).toBe('requested')
    db.settleWorkerTerminalRelease(resource.id, dispatchId)
  }
}

function countRows(
  db: OrchestrationDb,
  table: 'tasks' | 'dispatch_contexts' | 'worker_dispatches'
): number {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COUNT(*) always returns a single numeric count.
  const row = db.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }
  return row.count
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const harness of harnesses.splice(0)) {
    try {
      harness.db.close()
    } catch {
      // Already closed inside a migration test.
    }
    if (harness.dir) {
      rmSync(harness.dir, { recursive: true, force: true })
    }
  }
})

describe('Per-Bot concurrent worker limit enforcement', () => {
  it('enforces the limit across different Runs and chats, rejects before side effects, and isolates other Bots', () => {
    const { db } = openDb()
    const chat1 = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
    const chat2 = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
    const chat3 = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
    const betaChat = testOrcaSessionId('44444444-4444-4444-8444-444444444444')
    const run1 = createTestRun(db, 'run-1', chat1)
    const run2 = createTestRun(db, 'run-2', chat2)
    const run3 = createTestRun(db, 'run-3', chat3)

    const botA: BotWorkerConcurrencyPolicy = { botId: 'bot-alpha', botLabel: 'Alpha', limit: 2 }
    const botB: BotWorkerConcurrencyPolicy = { botId: 'bot-beta', botLabel: 'Beta', limit: 1 }

    const w1 = startWorker(db, {
      runId: run1.id,
      spec: 'task 1 in chat 1',
      creator: { kind: 'session', orcaSessionId: chat1 },
      botConcurrency: botA
    })
    const w2 = startWorker(db, {
      runId: run2.id,
      spec: 'task 2 in chat 2',
      creator: { kind: 'session', orcaSessionId: chat2 },
      botConcurrency: botA
    })

    expect(w1.dispatch.bot_id).toBe('bot-alpha')
    expect(w2.dispatch.bot_id).toBe('bot-alpha')
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(2)

    const tasksBefore = countRows(db, 'tasks')
    const dispatchesBefore = countRows(db, 'dispatch_contexts')
    const workersBefore = countRows(db, 'worker_dispatches')

    let rejected: unknown
    try {
      startWorker(db, {
        runId: run3.id,
        spec: 'task 3 should be rejected',
        creator: { kind: 'session', orcaSessionId: chat3 },
        botConcurrency: botA
      })
    } catch (error) {
      rejected = error
    }

    if (!(rejected instanceof OrchestrationError)) {
      throw new Error(`Expected OrchestrationError, got ${String(rejected)}`)
    }
    expect(rejected.code).toBe(BOT_WORKER_LIMIT_REACHED_CODE)
    expect(rejected.data).toMatchObject({
      effectsApplied: false,
      botId: 'bot-alpha',
      limit: 2,
      occupiedSlots: 2
    })
    // No task, dispatch, or worker row was created on rejection.
    expect(countRows(db, 'tasks')).toBe(tasksBefore)
    expect(countRows(db, 'dispatch_contexts')).toBe(dispatchesBefore)
    expect(countRows(db, 'worker_dispatches')).toBe(workersBefore)

    // Another Bot still has its own independent allowance.
    const other = startWorker(db, {
      runId: run3.id,
      spec: 'beta task',
      creator: { kind: 'session', orcaSessionId: betaChat },
      botConcurrency: botB
    })
    expect(other.dispatch.bot_id).toBe('bot-beta')
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-beta' })).toBe(1)
  })

  it('stamps bot_id when limit is unset so a limit added later immediately accounts for running workers', () => {
    const { db } = openDb()
    const run = createTestRun(db, 'run-unlimited')

    const w1 = startWorker(db, {
      runId: run.id,
      spec: 'started while unlimited',
      botConcurrency: { botId: 'bot-alpha' }
    })
    expect(w1.dispatch.bot_id).toBe('bot-alpha')
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)

    // Owner later configures limit = 1: next start is immediately rejected.
    expect(() =>
      startWorker(db, {
        runId: run.id,
        spec: 'blocked after limit configured',
        botConcurrency: { botId: 'bot-alpha', limit: 1 }
      })
    ).toThrow(OrchestrationError)
  })

  it('counts completed --keep-open workers until confirmed release, and frees the slot once released', () => {
    const { db } = openDb()
    const run = createTestRun(db, 'run-keep-open')
    const policy: BotWorkerConcurrencyPolicy = { botId: 'bot-alpha', limit: 1 }

    const first = startWorker(db, {
      runId: run.id,
      spec: 'kept open worker',
      botConcurrency: policy
    })
    attachAndSettleWorker(db, first.dispatch.id, first.task.id, {
      handle: 'term-kept-1',
      paneKey: 'pane:kept-1',
      processIncarnation: 'epoch-1:11111111-1111-4111-8111-111111111111',
      releaseState: 'retained'
    })

    // Task succeeded, but its kept-open resource still holds the slot.
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)
    expect(() =>
      startWorker(db, { runId: run.id, spec: 'blocked by kept-open', botConcurrency: policy })
    ).toThrow(OrchestrationError)

    // Confirming release returns the slot.
    const keptResource = db.getWorkerTerminalResourceByOwner(first.dispatch.id)
    expect(keptResource).toBeDefined()
    const releaseRequest = db.requestWorkerTerminalRelease(first.dispatch.id)
    expect(releaseRequest.disposition).toBe('requested')
    db.settleWorkerTerminalRelease(keptResource!.id, first.dispatch.id)
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(0)

    const second = startWorker(db, {
      runId: run.id,
      spec: 'allowed after release',
      botConcurrency: policy
    })
    expect(second.dispatch.bot_id).toBe('bot-alpha')
  })

  it('allows follow-up reuse of a retained worker at the limit without double-counting', () => {
    const { db } = openDb()
    const run = createTestRun(db, 'run-reuse')
    const policy: BotWorkerConcurrencyPolicy = { botId: 'bot-alpha', limit: 1 }

    const first = startWorker(db, { runId: run.id, spec: 'initial work', botConcurrency: policy })
    const reuseIncarnation = 'epoch-1:22222222-2222-4222-8222-222222222222'
    attachAndSettleWorker(db, first.dispatch.id, first.task.id, {
      handle: 'term-reuse-1',
      paneKey: 'pane:reuse-1',
      processIncarnation: reuseIncarnation,
      releaseState: 'retained'
    })

    const retainedResource = db.getWorkerTerminalResourceByOwner(first.dispatch.id)
    expect(retainedResource).toBeDefined()

    const followUp = startWorker(db, {
      runId: run.id,
      spec: 'follow up on same worker',
      botConcurrency: policy,
      followUpOf: first.dispatch.id,
      retainedChat: {
        authority: {
          resourceId: retainedResource!.id,
          ownerDispatchId: first.dispatch.id,
          handle: 'term-reuse-1',
          paneKey: 'pane:reuse-1',
          processIncarnation: reuseIncarnation,
          hostScope: TEST_HOST_SCOPE
        },
        worktreeId: 'wt-1',
        effects: []
      }
    })

    expect(followUp.dispatch.bot_id).toBe('bot-alpha')
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)

    // Starting a separate second worker is still rejected.
    expect(() =>
      startWorker(db, { runId: run.id, spec: 'extra worker', botConcurrency: policy })
    ).toThrow(OrchestrationError)
  })

  it('counts remote-owned placements and dispatches against the same Bot limit and frees on settlement', () => {
    const { db } = openDb()
    const run = createTestRun(db, 'run-remote')
    const policy: BotWorkerConcurrencyPolicy = { botId: 'bot-alpha', limit: 2 }

    // 1 local worker
    startWorker(db, { runId: run.id, spec: 'local worker', botConcurrency: policy })

    // 1 remote-owned placement fills the 2nd slot
    const link = openRemoteRunLink(
      db,
      run.id,
      { environmentId: 'env-remote-1', name: 'build-box', peerFingerprint: 'fp-1' },
      () => {}
    )
    const reserved = reserveRemotePlacement(db, {
      link,
      taskId: 'task_remote_1',
      requestKey: 'req-1',
      creator: { kind: 'session', orcaSessionId: DEFAULT_CHAT_SESSION },
      create: { spec: 'remote task 1' },
      botConcurrency: policy
    })
    expect(reserved.placement.bot_id).toBe('bot-alpha')
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(2)

    // Idempotent retry of the same reserved placement does not double-count itself.
    const retry = reserveRemotePlacement(db, {
      link,
      taskId: 'task_remote_1',
      requestKey: 'req-1',
      creator: { kind: 'session', orcaSessionId: DEFAULT_CHAT_SESSION },
      botConcurrency: policy
    })
    expect(retry.sendAttempt).toBe(2)

    // A 3rd worker (remote or local) is rejected atomically.
    const tasksBefore = countRows(db, 'tasks')
    expect(() =>
      reserveRemotePlacement(db, {
        link,
        taskId: 'task_remote_2',
        requestKey: 'req-2',
        creator: { kind: 'session', orcaSessionId: DEFAULT_CHAT_SESSION },
        create: { spec: 'remote task 2 blocked' },
        botConcurrency: policy
      })
    ).toThrow(OrchestrationError)
    expect(countRows(db, 'tasks')).toBe(tasksBefore)

    // Adopting the remote start transfers bot_id into remote_dispatches without double-counting.
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: 'task_remote_1',
      requestKey: 'req-1',
      dispatchId: 'ctx_remote_1',
      agent: 'codex'
    })
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(2)

    // Settling the remote dispatch returns its slot.
    recordRemoteDispatchState(db, 'ctx_remote_1', {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: 'codex'
    })
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)
  })

  it('enforces the limit atomically for direct createDispatchContext without changing task status on refusal', () => {
    const { db } = openDb()
    const run = createTestRun(db, 'run-direct')
    const policy: BotWorkerConcurrencyPolicy = { botId: 'bot-alpha', limit: 1 }

    const t1 = db.createTask({ runId: run.id, spec: 'direct 1' })
    const t2 = db.createTask({ runId: run.id, spec: 'direct 2' })

    const d1 = db.createDispatchContext({
      taskId: t1.id,
      assigneeHandle: 'term-1',
      creator: { kind: 'session', orcaSessionId: DEFAULT_CHAT_SESSION },
      maxDepth: 2,
      botConcurrency: policy
    })
    expect(d1.bot_id).toBe('bot-alpha')

    expect(() =>
      db.createDispatchContext({
        taskId: t2.id,
        assigneeHandle: 'term-2',
        creator: { kind: 'session', orcaSessionId: DEFAULT_CHAT_SESSION },
        maxDepth: 2,
        botConcurrency: policy
      })
    ).toThrow(OrchestrationError)
    expect(db.getTask(t2.id)?.status).toBe('ready')
  })

  it('recognizes duplicate mutationReceipt retries before checking the concurrency limit', () => {
    const { db } = openDb()
    const run = createTestRun(db, 'run-receipt-idempotency')
    const policy: BotWorkerConcurrencyPolicy = { botId: 'bot-alpha', limit: 1 }
    const receipt = {
      callerFingerprint: 'caller-1',
      requestId: 'req-idempotent-1',
      method: 'orchestration.worker.start',
      payloadHash: 'hash-1'
    }

    startWorker(db, {
      runId: run.id,
      spec: 'fills the sole slot',
      botConcurrency: policy,
      mutationReceipt: receipt
    })

    let retryError: unknown
    try {
      startWorker(db, {
        runId: run.id,
        spec: 'fills the sole slot',
        botConcurrency: policy,
        mutationReceipt: receipt
      })
    } catch (error) {
      retryError = error
    }
    if (!(retryError instanceof OrchestrationError)) {
      throw new Error(`Expected OrchestrationError, got ${String(retryError)}`)
    }
    expect(retryError.code).toBe('operation_unknown')
  })

  it('serializes concurrent reservations across two connections so strictly N workers are admitted', () => {
    const first = openDb()
    const second = openDb(first.path)
    const run = createTestRun(first.db, 'run-race')
    const policy: BotWorkerConcurrencyPolicy = { botId: 'bot-race', limit: 1 }

    const sqlite = first.db.db
    const realExec = sqlite.exec.bind(sqlite)
    let raced = false
    vi.spyOn(sqlite, 'exec').mockImplementation((sql) => {
      if (!raced && sql === 'BEGIN IMMEDIATE') {
        raced = true
        // Before connection 1 acquires BEGIN IMMEDIATE, connection 2 claims the sole slot.
        const winner = startWorker(second.db, {
          runId: run.id,
          spec: 'concurrent winner',
          botConcurrency: policy
        })
        expect(winner.dispatch.bot_id).toBe('bot-race')
      }
      return realExec(sql)
    })

    let caught: unknown
    try {
      startWorker(first.db, {
        runId: run.id,
        spec: 'concurrent loser',
        botConcurrency: policy
      })
    } catch (error) {
      caught = error
    }

    if (!(caught instanceof OrchestrationError)) {
      throw new Error(`Expected OrchestrationError, got ${String(caught)}`)
    }
    expect(caught.code).toBe(BOT_WORKER_LIMIT_REACHED_CODE)
    expect(countOccupiedBotWorkerSlots(first.db, { botId: 'bot-race' })).toBe(1)
    expect(countRows(first.db, 'worker_dispatches')).toBe(1)
  })

  it('migrates a v52 database to v53 with dispatch_contexts.bot_id preserving existing rows', () => {
    const { db, path } = openDb()
    expect(SCHEMA_VERSION).toBe(53)
    const run = createTestRun(db, 'pre-v53-run')
    const started = startWorker(db, { runId: run.id, spec: 'pre-upgrade worker' })

    // Simulate a v52 database by dropping the v53 column and index and resetting user_version to 52.
    db.db.exec('DROP INDEX IF EXISTS idx_dispatch_bot_id')
    db.db.exec('ALTER TABLE dispatch_contexts DROP COLUMN bot_id')
    db.db.exec('PRAGMA user_version = 52')
    db.close()

    const reopened = openDb(path)
    const row = reopened.db.getDispatchContextById(started.dispatch.id)
    expect(row).toBeDefined()
    expect(row?.bot_id).toBeNull()
    // Legacy pre-v53 row is still counted when legacy fallback resolves its Bot id.
    expect(
      countOccupiedBotWorkerSlots(reopened.db, {
        botId: 'bot-legacy',
        resolveLegacyBotId: () => 'bot-legacy'
      })
    ).toBe(1)
  })
})
