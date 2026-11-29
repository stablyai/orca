import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationError } from '../../orchestration-error'
import { SCHEMA_VERSION } from '../contract-constants'
import { OrchestrationDb } from '../orchestration-db'
import { openRemoteRunLink } from '../remote-owned/remote-run-links'
import { recordRemoteStart, reserveRemotePlacement } from '../remote-owned/remote-placements'
import { countOccupiedBotWorkerSlots, type BotWorkerConcurrencyPolicy } from './bot-worker-concurrency'

type Harness = { db: OrchestrationDb; dir: string; path: string }
const harnesses: Harness[] = []
const DEFAULT_CHAT_SESSION = testOrcaSessionId('00000000-0000-4000-8000-0000000000aa')
const TEST_HOST_SCOPE = '{"kind":"local"}'

function openDb(existingPath?: string): Harness {
  const dir = existingPath ? '' : mkdtempSync(join(tmpdir(), 'orca-bot-reuse-slot-'))
  const path = existingPath ?? join(dir, 'orchestration.db')
  const db = new OrchestrationDb(path)
  const harness = { db, dir, path }
  harnesses.push(harness)
  return harness
}

function createTestRun(db: OrchestrationDb, objective: string) {
  return db.createRun({
    objective,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  })
}

function startWorker(
  db: OrchestrationDb,
  args: { runId: string; spec: string; botConcurrency?: BotWorkerConcurrencyPolicy }
) {
  return db.createStartingWorkerDispatch({
    taskRunId: args.runId,
    taskSpec: args.spec,
    creator: { kind: 'session', orcaSessionId: DEFAULT_CHAT_SESSION },
    maxDepth: 2,
    startOptions: {
      worktree: 'new',
      mode: { kind: 'structured-chat' as const },
      resolvedWorktreeId: null,
      name: null,
      repo: null,
      baseBranch: null,
      terminal: null,
      agent: 'codex',
      launch: { agent: 'codex', mode: { kind: 'structured-chat' as const }, source: 'default' as const },
      timeoutMs: 60_000,
      setup: 'run' as const,
      setupSource: 'orchestration_default' as const
    },
    runtimeEpoch: 'epoch-1',
    botConcurrency: args.botConcurrency
  })
}

function retainAndSettle(
  db: OrchestrationDb,
  dispatchId: string,
  taskId: string,
  args: { handle: string; paneKey: string; processIncarnation: string }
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
  db.retainWorkerTerminalResource(dispatchId)
  db.settleWorkerReport({ taskId, dispatchId, outcome: 'succeeded', result: 'done' })
}

afterEach(() => {
  while (harnesses.length > 0) {
    const harness = harnesses.pop()!
    try {
      harness.db.close()
    } catch {
      // ignore already closed DB
    }
    if (harness.dir) {
      rmSync(harness.dir, { recursive: true, force: true })
    }
  }
})

describe('bot-worker-reuse-slot and v53 migration', () => {
  it('deduplicates plain --terminal reuse across the startup window and handles slept kept-open terminals', () => {
    const { db } = openDb()
    const run = createTestRun(db, 'run-plain-terminal-reuse')
    const policy2 = { botId: 'bot-reuse', botLabel: 'Reuse Bot', limit: 2 }

    const w1 = startWorker(db, { runId: run.id, spec: 'w1', botConcurrency: policy2 })
    retainAndSettle(db, w1.dispatch.id, w1.task.id, {
      handle: 'term_reuse_1',
      paneKey: 'pane_reuse_1',
      processIncarnation: 'inc_agent_1'
    })
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-reuse' })).toBe(1)

    // W2 reuses W1's kept-open terminal (plain --terminal): before bindTerminal transfers custody,
    // W2 is still 'starting' and W1's terminal resource is still 'retained', yet only 1 slot is occupied.
    const w2 = startWorker(db, {
      runId: run.id,
      spec: 'w2 reuse',
      botConcurrency: {
        ...policy2,
        reuseTerminal: {
          terminalHandle: 'term_reuse_1',
          paneKey: 'pane_reuse_1',
          processIncarnation: 'inc_agent_1',
          hostScope: TEST_HOST_SCOPE
        }
      }
    })
    expect(w2.worker.replaces_dispatch_id).toBe(w1.dispatch.id)
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-reuse' })).toBe(1)

    // At limit = 2, a concurrent fresh start W3 is admitted during W2's startup window.
    const w3 = startWorker(db, { runId: run.id, spec: 'w3 fresh', botConcurrency: policy2 })
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-reuse' })).toBe(2)

    // A 3rd concurrent start (even claiming the same reuseTerminal) is rejected at 2/2.
    expect(() =>
      startWorker(db, {
        runId: run.id,
        spec: 'w4 blocked',
        botConcurrency: {
          ...policy2,
          reuseTerminal: {
            terminalHandle: 'term_reuse_1',
            paneKey: 'pane_reuse_1',
            processIncarnation: 'inc_agent_1',
            hostScope: TEST_HOST_SCOPE
          }
        }
      })
    ).toThrow(OrchestrationError)

    // If W2 fails before custody transfer, W1's kept-open terminal resumes occupying its slot (1 + W3 = 2).
    db.failWorkerStart(w2.dispatch.id, 'launch', 'startup failed')
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-reuse' })).toBe(2)

    // Finish W3 so only W1's kept-open terminal occupies a slot, then test slept reuse at limit = 1
    // where the terminal's processIncarnation is null or changed to a new shell incarnation.
    db.markWorkerDispatchReady(w3.dispatch.id)
    db.settleWorkerReport({
      taskId: w3.task.id,
      dispatchId: w3.dispatch.id,
      outcome: 'succeeded',
      result: 'done'
    })
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-reuse' })).toBe(1)

    const wSlept = startWorker(db, {
      runId: run.id,
      spec: 'w slept reuse at limit 1',
      botConcurrency: {
        botId: 'bot-reuse',
        botLabel: 'Reuse Bot',
        limit: 1,
        reuseTerminal: {
          terminalHandle: 'term_reuse_1',
          paneKey: 'pane_reuse_1',
          processIncarnation: null,
          hostScope: TEST_HOST_SCOPE
        }
      }
    })
    expect(wSlept.worker.replaces_dispatch_id).toBe(w1.dispatch.id)
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-reuse' })).toBe(1)

    // Fail wSlept and test shell-incarnation mismatch at limit = 1 too.
    db.failWorkerStart(wSlept.dispatch.id, 'launch', 'cancelled')
    const wShell = startWorker(db, {
      runId: run.id,
      spec: 'w shell incarnation reuse at limit 1',
      botConcurrency: {
        botId: 'bot-reuse',
        botLabel: 'Reuse Bot',
        limit: 1,
        reuseTerminal: {
          terminalHandle: 'term_reuse_1',
          paneKey: 'pane_reuse_1',
          processIncarnation: 'inc_shell_after_sleep',
          hostScope: TEST_HOST_SCOPE
        }
      }
    })
    expect(wShell.worker.replaces_dispatch_id).toBe(w1.dispatch.id)
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-reuse' })).toBe(1)
  })

  it('computes occupied slots outside a target paired server via excludeEnvironmentId', () => {
    const { db } = openDb()
    const run = createTestRun(db, 'run-outside-env')
    const policy = { botId: 'bot-cross', limit: 5 }

    startWorker(db, { runId: run.id, spec: 'local w1', botConcurrency: policy })
    const linkB = openRemoteRunLink(
      db,
      run.id,
      { environmentId: 'env-b', name: 'Server B', peerFingerprint: 'fp-b' },
      () => {}
    )
    const linkC = openRemoteRunLink(
      db,
      run.id,
      { environmentId: 'env-c', name: 'Server C', peerFingerprint: 'fp-c' },
      () => {}
    )
    reserveRemotePlacement(db, {
      link: linkB,
      taskId: 'task_b1',
      requestKey: 'req-b1',
      creator: { kind: 'session', orcaSessionId: DEFAULT_CHAT_SESSION },
      create: { spec: 'remote b1' },
      botConcurrency: policy
    })
    reserveRemotePlacement(db, {
      link: linkC,
      taskId: 'task_c1',
      requestKey: 'req-c1',
      creator: { kind: 'session', orcaSessionId: DEFAULT_CHAT_SESSION },
      create: { spec: 'remote c1' },
      botConcurrency: policy
    })
    recordRemoteStart(db, {
      conversationId: linkC.conversation_id,
      taskId: 'task_c1',
      requestKey: 'req-c1',
      dispatchId: 'ctx_c1',
      agent: 'codex'
    })

    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-cross' })).toBe(3)
    expect(
      countOccupiedBotWorkerSlots(db, { botId: 'bot-cross', excludeEnvironmentId: 'env-b' })
    ).toBe(2)
    expect(
      countOccupiedBotWorkerSlots(db, { botId: 'bot-cross', excludeEnvironmentId: 'env-c' })
    ).toBe(2)
  })

  it('migrates a v52 database to v53 across dispatch_contexts, worker_dispatches, remote_placements, remote_dispatches, and peer_runs', () => {
    const { db, path } = openDb()
    expect(SCHEMA_VERSION).toBe(53)
    const run = createTestRun(db, 'pre-v53-run')
    const started = startWorker(db, { runId: run.id, spec: 'pre-upgrade worker' })

    for (const index of [
      'idx_dispatch_bot_id',
      'idx_worker_dispatches_replaces',
      'idx_remote_placements_bot_id',
      'idx_remote_placements_legacy_reserved',
      'idx_remote_dispatches_bot_id',
      'idx_remote_dispatches_legacy_active'
    ]) {
      db.db.exec(`DROP INDEX IF EXISTS ${index}`)
    }
    for (const [table, column] of [
      ['dispatch_contexts', 'bot_id'],
      ['worker_dispatches', 'replaces_dispatch_id'],
      ['remote_placements', 'bot_id'],
      ['remote_dispatches', 'bot_id'],
      ['peer_runs', 'bot_id'],
      ['peer_runs', 'bot_label'],
      ['peer_runs', 'bot_worker_limit']
    ] as const) {
      db.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`)
    }
    db.db.exec('PRAGMA user_version = 52')
    db.close()

    const reopened = openDb(path)
    expect(reopened.db.hasColumn('dispatch_contexts', 'bot_id')).toBe(true)
    expect(reopened.db.hasColumn('worker_dispatches', 'replaces_dispatch_id')).toBe(true)
    expect(reopened.db.hasColumn('remote_placements', 'bot_id')).toBe(true)
    expect(reopened.db.hasColumn('remote_dispatches', 'bot_id')).toBe(true)
    expect(reopened.db.hasColumn('peer_runs', 'bot_id')).toBe(true)
    expect(reopened.db.hasColumn('peer_runs', 'bot_label')).toBe(true)
    expect(reopened.db.hasColumn('peer_runs', 'bot_worker_limit')).toBe(true)
    expect(reopened.db.hasColumn('peer_runs', 'bot_worker_limit_revision')).toBe(true)
    expect(reopened.db.hasColumn('worker_terminal_resources', 'user_retained_slot')).toBe(true)
    expect(reopened.db.hasColumn('remote_dispatches', 'terminal_retained')).toBe(true)
    const row = reopened.db.getDispatchContextById(started.dispatch.id)
    expect(row).toBeDefined()
    expect(row?.bot_id).toBeNull()
    expect(
      countOccupiedBotWorkerSlots(reopened.db, {
        botId: 'bot-legacy',
        resolveLegacyBotId: () => 'bot-legacy'
      })
    ).toBe(1)
  })

  it('does not refuse reuse when only an older process incarnation on the same pane is releasing', () => {
    const { db } = openDb()
    const run = createTestRun(db, 'run-incarnation-release')
    const policy: BotWorkerConcurrencyPolicy = { botId: 'bot-inc', botLabel: 'Inc', limit: 2 }

    const oldWorker = startWorker(db, { runId: run.id, spec: 'older incarnation', botConcurrency: policy })
    retainAndSettle(db, oldWorker.dispatch.id, oldWorker.task.id, {
      handle: 'term_inc_old',
      paneKey: 'pane_inc_shared',
      processIncarnation: 'epoch-1:inc_old'
    })
    db.requestWorkerTerminalRelease(oldWorker.dispatch.id)

    // Reusing a newer process incarnation on the same pane must not be blocked by inc_old's release.
    const next = startWorker(db, {
      runId: run.id,
      spec: 'newer incarnation reuse',
      botConcurrency: {
        ...policy,
        reuseTerminal: {
          terminalHandle: 'term_inc_new',
          paneKey: 'pane_inc_shared',
          processIncarnation: 'epoch-1:inc_new',
          hostScope: TEST_HOST_SCOPE
        }
      }
    })
    expect(next.dispatch.id).toBeTruthy()
  })
})
