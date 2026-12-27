import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BotSchema } from '#shared/bot-types'
import type { BotWorkerFallbackPolicy } from '#shared/bots/core/bot-worker-fallback'
import { BotUpdate } from '#shared/rpc-contract/bots-lifecycle-params'
import { OrchestrationDb } from '../../db/orchestration-db'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import {
  recoverWorkerFromQuotaExhaustion,
  type LaunchSuccessorRequest,
  type WorkerQuotaRecoveryDeps
} from './worker-quota-pool-recovery'

const BASE_NOW = Date.parse('2026-12-27T12:00:00.000Z')
const HOUR_MS = 60 * 60 * 1000

const SAMPLE_POLICY: BotWorkerFallbackPolicy = {
  enabled: true,
  candidates: [
    { agent: 'codex', model: 'shared-model-a', quotaPool: 'shared-pool-1' },
    { agent: 'codex', model: 'shared-model-b', quotaPool: 'shared-pool-1' },
    { agent: 'antigravity', model: 'independent-model-c', quotaPool: 'independent-pool-c' },
    { agent: 'antigravity', model: 'independent-model-d', quotaPool: 'independent-pool-d' },
    { agent: 'grok', quotaPool: 'independent-pool-e' }
  ]
}

const tempDirs: string[] = []
const openDbs: OrchestrationDb[] = []

afterEach(() => {
  while (openDbs.length > 0) {
    const db = openDbs.pop()
    if (db && !db.isClosed) {
      db.close()
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function openDb(filePath?: string): OrchestrationDb {
  const db = new OrchestrationDb(filePath ?? ':memory:')
  openDbs.push(db)
  return db
}

function seedTaskAndDispatch(db: OrchestrationDb, worktreeId = 'wt_task_1') {
  const run = db.runs.createRun({
    objective: 'implement feature',
    coordinatorHandle: 'orca_session_id:coord-a',
    coordinatorPaneKey: null
  })
  const task = db.tasks.createTask({ spec: 'do the task', runId: run.id })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: `term_${dispatch.id}`,
    paneKey: `pane:${dispatch.id}`,
    processIncarnation: `proc:${dispatch.id}`,
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId,
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  return { run, task, dispatch }
}

function createDeps(
  db: OrchestrationDb,
  overrides: Partial<WorkerQuotaRecoveryDeps> & {
    launches?: LaunchSuccessorRequest[]
    policy?: BotWorkerFallbackPolicy | undefined
    nowRef?: { value: number }
  } = {}
): { deps: WorkerQuotaRecoveryDeps; launches: LaunchSuccessorRequest[]; notifications: string[] } {
  const launches = overrides.launches ?? []
  const notifications: string[] = []
  const nowRef = overrides.nowRef ?? { value: BASE_NOW }
  const deps: WorkerQuotaRecoveryDeps = {
    getDb: () => db,
    runtimeEpoch: overrides.runtimeEpoch ?? 'runtime-1',
    now: () => nowRef.value,
    resolvePolicy: overrides.resolvePolicy ?? (() => overrides.policy ?? SAMPLE_POLICY),
    isAgentAvailable: overrides.isAgentAvailable,
    reconcileExternalEffect: overrides.reconcileExternalEffect,
    launchSuccessor:
      overrides.launchSuccessor ??
      (async (request) => {
        launches.push(request)
        return { dispatchId: `ctx_successor_${launches.length}` }
      }),
    notify: (handle, type, id) => {
      notifications.push(`${handle}:${type}:${id ?? ''}`)
    }
  }
  return { deps, launches, notifications }
}

describe('worker quota-pool recovery', () => {
  it('stays disabled when opt-in policy is absent or disabled', async () => {
    const db = openDb()
    const { task, dispatch } = seedTaskAndDispatch(db)
    const { deps, launches } = createDeps(db, {
      policy: { enabled: false, candidates: SAMPLE_POLICY.candidates }
    })

    const outcome = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: task.id,
        dispatchId: dispatch.id,
        turnKey: 'turn-1',
        scopeId: 'bot-1',
        interruptedAgent: 'codex',
        interruptedModel: 'shared-model-a',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${dispatch.id}`
      },
      deps
    )

    expect(outcome.kind).toBe('skipped_disabled')
    expect(launches).toHaveLength(0)
    expect(db.workerQuotaPools.listPools('bot-1', BASE_NOW)).toHaveLength(0)
  })

  it('skips the entire shared pool on confirmed exhaustion and resumes on an independent pool', async () => {
    const db = openDb()
    const { task, dispatch, run } = seedTaskAndDispatch(db)
    const resetsAtMs = BASE_NOW + 2 * HOUR_MS
    const { deps, launches } = createDeps(db)

    const outcome = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: task.id,
        dispatchId: dispatch.id,
        turnKey: 'turn-1',
        scopeId: 'bot-1',
        interruptedAgent: 'codex',
        interruptedModel: 'shared-model-a',
        permissionMode: 'accept-edits',
        failureKind: 'usageLimitReached',
        failureText: 'Quota exceeded',
        resetsAtMs,
        fromHandle: `term_${dispatch.id}`
      },
      deps
    )

    expect(outcome.kind).toBe('resumed')
    if (outcome.kind === 'resumed') {
      expect(outcome.exhaustedPool.poolId).toBe('shared-pool-1')
      expect(outcome.successor.quotaPool).toBe('independent-pool-c')
      expect(outcome.successor.agent).toBe('antigravity')
      expect(outcome.successor.model).toBe('independent-model-c')
      expect(outcome.permissionMode).toBe('accept-edits')
    }
    expect(launches).toHaveLength(1)
    expect(launches[0].candidate.quotaPool).toBe('independent-pool-c')
    expect(launches[0].permissionMode).toBe('accept-edits')
    expect(db.workerQuotaPools.isPoolExhausted('bot-1', 'shared-pool-1', BASE_NOW)).toBe(true)
    expect(db.workerQuotaPools.isPoolExhausted('bot-1', 'independent-pool-c', BASE_NOW)).toBe(false)

    // Coordinator binding is untouched.
    expect(db.runs.getRun(run.id)?.coordinator_handle).toBe('orca_session_id:coord-a')

    // Report names exhausted pool and successor.
    const mailbox = dispatchReportMailbox(db, dispatch)
    const mail = db.inbox.getAllMessages(mailbox)
    expect(
      mail.some((m) => m.body.includes('shared-pool-1') && m.body.includes('independent-pool-c'))
    ).toBe(true)
    expect(mail.some((m) => m.body.includes('Coordinating bot was not switched.'))).toBe(true)
  })

  it('never treats transient, auth, test, or cancellation errors as pool exhaustion', async () => {
    const db = openDb()
    const { task, dispatch } = seedTaskAndDispatch(db)
    const { deps, launches } = createDeps(db)

    for (const failureKind of [
      'providerUnavailable',
      'notSignedIn',
      'antigravityAuthUnreachable',
      'providerResponseFailed',
      'cancelled',
      'providerExited',
      undefined
    ]) {
      const outcome = await recoverWorkerFromQuotaExhaustion(
        {
          taskId: task.id,
          dispatchId: dispatch.id,
          turnKey: `turn-${failureKind ?? 'none'}`,
          scopeId: 'bot-1',
          interruptedAgent: 'codex',
          interruptedModel: 'shared-model-a',
          failureKind,
          fromHandle: `term_${dispatch.id}`
        },
        deps
      )
      expect(outcome.kind).toBe('skipped_non_quota')
    }

    expect(launches).toHaveLength(0)
    expect(db.workerQuotaPools.listPools('bot-1', BASE_NOW)).toHaveLength(0)
  })

  it('persists exhaustion across restart until reset time or manual reactivation', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-quota-restart-'))
    tempDirs.push(dir)
    const dbPath = path.join(dir, 'orchestration.db')

    const first = openDb(dbPath)
    first.workerQuotaPools.markExhausted({
      scopeId: 'bot-1',
      poolId: 'shared-pool-1',
      now: BASE_NOW,
      resetsAtMs: BASE_NOW + HOUR_MS,
      sourceAgent: 'codex'
    })
    first.workerQuotaPools.markExhausted({
      scopeId: 'bot-1',
      poolId: 'manual-only-pool',
      now: BASE_NOW,
      sourceAgent: 'grok'
    })
    first.close()

    const reopened = openDb(dbPath)
    expect(
      reopened.workerQuotaPools.isPoolExhausted('bot-1', 'shared-pool-1', BASE_NOW + 30_000)
    ).toBe(true)
    expect(
      reopened.workerQuotaPools.isPoolExhausted('bot-1', 'shared-pool-1', BASE_NOW + HOUR_MS)
    ).toBe(false)

    // Without resetsAt, exhaustion survives restart until manual reactivation.
    expect(
      reopened.workerQuotaPools.isPoolExhausted(
        'bot-1',
        'manual-only-pool',
        BASE_NOW + 24 * HOUR_MS
      )
    ).toBe(true)
    reopened.workerQuotaPools.reactivatePool('bot-1', 'manual-only-pool', BASE_NOW + 24 * HOUR_MS)
    expect(
      reopened.workerQuotaPools.isPoolExhausted(
        'bot-1',
        'manual-only-pool',
        BASE_NOW + 24 * HOUR_MS
      )
    ).toBe(false)
  })

  it('keeps durable checkpoints accessible after a manual coordinator switch', async () => {
    const db = openDb()
    const { run, task, dispatch } = seedTaskAndDispatch(db, 'wt_shared_42')

    const saved = db.workerCheckpoints.recordCheckpoint(
      {
        taskId: task.id,
        worktreeId: 'wt_shared_42',
        dispatchId: dispatch.id,
        branch: 'feat/demo',
        headSha: 'abc1234',
        dirty: true,
        completedSteps: ['Created domain schema', 'Implemented store'],
        pendingChanges: ['Wire RPC handler'],
        verification: [{ command: 'pnpm tc:node', status: 'passed', summary: '0 errors' }],
        externalEffects: [
          {
            kind: 'git_push',
            target: 'origin/feat/demo',
            status: 'confirmed',
            reference: 'abc1234',
            observedAt: new Date(BASE_NOW).toISOString()
          }
        ],
        summary: 'Core work complete; RPC pending',
        recordedBy: 'orca_session_id:coord-a'
      },
      BASE_NOW
    )
    expect(saved.revision).toBe(1)

    // Simulate manual coordinator switch.
    db.runBindings.bindRun({
      runId: run.id,
      coordinatorHandle: 'orca_session_id:coord-b',
      coordinatorPaneKey: null
    })
    const byTask = db.workerCheckpoints.getLatestCheckpoint(task.id)
    const byWorktree = db.workerCheckpoints.getLatestCheckpointForWorktree('wt_shared_42')
    expect(byTask?.completedSteps).toEqual(['Created domain schema', 'Implemented store'])
    expect(byWorktree?.pendingChanges).toEqual(['Wire RPC handler'])
    expect(byWorktree?.verification[0]?.status).toBe('passed')

    const { deps, launches } = createDeps(db)
    const outcome = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: task.id,
        dispatchId: dispatch.id,
        turnKey: 'turn-switch',
        scopeId: 'bot-1',
        interruptedAgent: 'codex',
        interruptedModel: 'shared-model-a',
        permissionMode: 'ask',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${dispatch.id}`
      },
      deps
    )

    expect(outcome.kind).toBe('resumed')
    expect(launches[0].resumeBrief).toContain('Created domain schema')
    expect(launches[0].resumeBrief).toContain('Wire RPC handler')
    expect(launches[0].resumeBrief).toContain('DO NOT repeat')
    expect(launches[0].resumeBrief).toContain('origin/feat/demo')
  })

  it('pauses and reports when uncertain external side effects cannot be confirmed', async () => {
    const db = openDb()
    const { task, dispatch } = seedTaskAndDispatch(db, 'wt_uncertain')
    db.workerCheckpoints.recordCheckpoint(
      {
        taskId: task.id,
        worktreeId: 'wt_uncertain',
        dispatchId: dispatch.id,
        completedSteps: ['Committed changes'],
        pendingChanges: [],
        verification: [],
        externalEffects: [
          {
            kind: 'pull_request',
            target: 'org/repo#feat',
            status: 'uncertain',
            observedAt: new Date(BASE_NOW).toISOString()
          }
        ]
      },
      BASE_NOW
    )

    const { deps, launches } = createDeps(db, {
      reconcileExternalEffect: async () => ({
        status: 'uncertain',
        note: 'Git host timed out'
      })
    })
    const outcome = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: task.id,
        dispatchId: dispatch.id,
        turnKey: 'turn-uncertain',
        scopeId: 'bot-1',
        interruptedAgent: 'codex',
        interruptedModel: 'shared-model-a',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${dispatch.id}`
      },
      deps
    )

    expect(outcome.kind).toBe('paused_uncertain_side_effect')
    if (outcome.kind === 'paused_uncertain_side_effect') {
      expect(outcome.uncertainEffects).toHaveLength(1)
      expect(outcome.uncertainEffects[0].note).toContain('timed out')
    }
    expect(launches).toHaveLength(0)
  })

  it('reconciles uncertain push to confirmed before launching successor', async () => {
    const db = openDb()
    const { task, dispatch } = seedTaskAndDispatch(db, 'wt_reconcile')
    db.workerCheckpoints.recordCheckpoint(
      {
        taskId: task.id,
        worktreeId: 'wt_reconcile',
        dispatchId: dispatch.id,
        completedSteps: ['Edited files'],
        pendingChanges: ['Run tests'],
        verification: [],
        externalEffects: [
          {
            kind: 'git_push',
            target: 'origin/main',
            status: 'uncertain',
            observedAt: new Date(BASE_NOW).toISOString()
          }
        ]
      },
      BASE_NOW
    )

    const { deps, launches } = createDeps(db, {
      reconcileExternalEffect: async () => ({
        status: 'confirmed',
        reference: 'deadbeef',
        note: 'Remote ref matches local HEAD'
      })
    })
    const outcome = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: task.id,
        dispatchId: dispatch.id,
        turnKey: 'turn-reconcile',
        scopeId: 'bot-1',
        interruptedAgent: 'codex',
        interruptedModel: 'shared-model-a',
        permissionMode: 'ask',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${dispatch.id}`
      },
      deps
    )

    expect(outcome.kind).toBe('resumed')
    expect(launches).toHaveLength(1)
    expect(launches[0].resumeBrief).toContain('Confirmed external effects (DO NOT repeat)')
    expect(launches[0].resumeBrief).toContain('deadbeef')
  })

  it('guarantees atomic single active worker under concurrent exhaustion events and idempotent replay', async () => {
    const db = openDb()
    const { task, dispatch } = seedTaskAndDispatch(db)
    const { deps, launches } = createDeps(db, {
      launchSuccessor: async (request) => {
        await new Promise((resolve) => setTimeout(resolve, 25))
        launches.push(request)
        return { dispatchId: 'ctx_only_one' }
      }
    })

    const [a, b] = await Promise.all([
      recoverWorkerFromQuotaExhaustion(
        {
          taskId: task.id,
          dispatchId: dispatch.id,
          turnKey: 'turn-race-1',
          scopeId: 'bot-1',
          interruptedAgent: 'codex',
          interruptedModel: 'shared-model-a',
          permissionMode: 'ask',
          failureKind: 'usageLimitReached',
          fromHandle: `term_${dispatch.id}`
        },
        deps
      ),
      recoverWorkerFromQuotaExhaustion(
        {
          taskId: task.id,
          dispatchId: dispatch.id,
          turnKey: 'turn-race-2',
          scopeId: 'bot-1',
          interruptedAgent: 'codex',
          interruptedModel: 'shared-model-a',
          permissionMode: 'ask',
          failureKind: 'usageLimitReached',
          fromHandle: `term_${dispatch.id}`
        },
        deps
      )
    ])

    const outcomes = [a.kind, b.kind].sort()
    expect(outcomes).toEqual(['resumed', 'skipped_already_active'])
    expect(launches).toHaveLength(1)

    // Replaying the settled event key is idempotent and does not relaunch.
    const replay = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: task.id,
        dispatchId: dispatch.id,
        turnKey: a.kind === 'resumed' ? 'turn-race-1' : 'turn-race-2',
        scopeId: 'bot-1',
        interruptedAgent: 'codex',
        interruptedModel: 'shared-model-a',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${dispatch.id}`
      },
      deps
    )
    expect(replay.kind).toBe('skipped_already_active')
    expect(launches).toHaveLength(1)
  })

  it('supersedes a stale claiming lock after a runtime restart', async () => {
    const db = openDb()
    const { task, dispatch } = seedTaskAndDispatch(db)

    // Simulate a prior process crashing mid-claim.
    const stale = db.workerRecoveries.tryClaimRecovery({
      eventKey: `${dispatch.id}:crashed-turn`,
      taskId: task.id,
      dispatchId: dispatch.id,
      scopeId: 'bot-1',
      runtimeEpoch: 'old-runtime',
      now: BASE_NOW
    })
    expect(stale.kind).toBe('claimed')

    const { deps, launches } = createDeps(db, { runtimeEpoch: 'new-runtime' })
    const recovered = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: task.id,
        dispatchId: dispatch.id,
        turnKey: 'restart-turn',
        scopeId: 'bot-1',
        interruptedAgent: 'codex',
        interruptedModel: 'shared-model-a',
        permissionMode: 'ask',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${dispatch.id}`
      },
      deps
    )
    expect(recovered.kind).toBe('resumed')
    expect(launches).toHaveLength(1)
    expect(db.workerRecoveries.getByEventKey(`${dispatch.id}:crashed-turn`)?.status).toBe(
      'superseded'
    )
  })

  it('fails closed and pauses when permissions cannot be preserved unchanged', async () => {
    const db = openDb()
    const { task, dispatch } = seedTaskAndDispatch(db)
    const { deps, launches } = createDeps(db)

    const outcome = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: task.id,
        dispatchId: dispatch.id,
        turnKey: 'turn-perm',
        scopeId: 'bot-1',
        interruptedAgent: 'codex',
        interruptedModel: 'shared-model-a',
        permissionMode: 'own',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${dispatch.id}`
      },
      deps
    )

    expect(outcome.kind).toBe('paused_no_safe_candidate')
    if (outcome.kind === 'paused_no_safe_candidate') {
      expect(
        outcome.skippedCandidates.some((entry) => entry.reason === 'permission_incompatible')
      ).toBe(true)
    }
    expect(launches).toHaveLength(0)
  })

  it('pauses when all approved candidate pools are exhausted', async () => {
    const db = openDb()
    const { task, dispatch } = seedTaskAndDispatch(db)
    db.workerQuotaPools.markExhausted({
      scopeId: 'bot-1',
      poolId: 'independent-pool-c',
      now: BASE_NOW
    })
    db.workerQuotaPools.markExhausted({
      scopeId: 'bot-1',
      poolId: 'independent-pool-d',
      now: BASE_NOW
    })
    db.workerQuotaPools.markExhausted({
      scopeId: 'bot-1',
      poolId: 'independent-pool-e',
      now: BASE_NOW
    })

    const { deps, launches } = createDeps(db)
    const outcome = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: task.id,
        dispatchId: dispatch.id,
        turnKey: 'turn-all-out',
        scopeId: 'bot-1',
        interruptedAgent: 'codex',
        interruptedModel: 'shared-model-a',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${dispatch.id}`
      },
      deps
    )

    expect(outcome.kind).toBe('paused_no_safe_candidate')
    expect(launches).toHaveLength(0)
  })

  it('validates optional workerFallback policy cleanly on BotSchema and BotUpdate', () => {
    const parsedUpdate = BotUpdate.safeParse({
      botId: 'bot_1',
      updates: { workerFallback: SAMPLE_POLICY }
    })
    expect(parsedUpdate.success).toBe(true)

    const duplicateRejected = BotUpdate.safeParse({
      botId: 'bot_1',
      updates: {
        workerFallback: {
          enabled: true,
          candidates: [
            { agent: 'codex', model: 'm1', quotaPool: 'p1' },
            { agent: 'codex', model: 'm1', quotaPool: 'p2' }
          ]
        }
      }
    })
    expect(duplicateRejected.success).toBe(false)

    // Invalid persisted policy falls back to undefined without losing the bot record.
    const parsedBot = BotSchema.safeParse({
      id: 'bot_1',
      name: 'Helper',
      hostId: 'local',
      folder: 'helper',
      folderWorkspaceId: 'ws_1',
      agent: 'codex',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      workerFallback: { enabled: 'yes' },
      createdAt: BASE_NOW,
      updatedAt: BASE_NOW
    })
    expect(parsedBot.success).toBe(true)
    if (parsedBot.success) {
      expect(parsedBot.data.workerFallback).toBeUndefined()
    }
  })
})
