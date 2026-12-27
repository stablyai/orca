import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import {
  resolveWorkerQuotaPoolStrict,
  type BotWorkerFallbackPolicy
} from '#shared/bots/core/bot-worker-fallback'
import { resolvePreservedPermissionMode } from '#shared/orchestration/workers/worker-quota-recovery'
import { OrchestrationDb } from '../../db/orchestration-db'
import { LOCAL_CLI_RPC_CALLER } from '../../../rpc/callers/rpc-caller-identity'
import { OWNER_RPC_CALLER_SCOPE } from '../../../rpc/callers/rpc-caller-scope'
import { ownerConfigOrResetAllowed } from '../../../rpc/methods/bots/access/caller-gates'
import { resolveDispatchCallerWorktreeId } from '../../../rpc/methods/orchestration/orchestration-caller-workspace'
import type { RpcContext } from '../../../rpc/core'
import {
  createDefaultExternalEffectReconciler,
  type CommandRunner
} from './worker-external-effect-reconcilers'
import {
  recoverWorkerFromQuotaExhaustion,
  type LaunchSuccessorRequest,
  type LaunchSuccessorResult
} from './worker-quota-pool-recovery'
import {
  createWorkerQuotaRecoveryRuntimeHook,
  retireExhaustedDispatchForSuccessor
} from './worker-quota-pool-runtime'
import { ORCHESTRATION_WORKER_RECOVERY_METHODS } from '../../../rpc/methods/orchestration/worker/worker-recovery-methods'

const BASE_NOW = Date.parse('2026-12-27T12:00:00.000Z')
const FULL_SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const FULL_SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const COORD_SESSION = testOrcaSessionId('33333333-3333-4333-8333-333333333333')

const dbs: OrchestrationDb[] = []
const dirs: string[] = []

afterEach(() => {
  while (dbs.length > 0) {
    const db = dbs.pop()
    if (db && !db.isClosed) {
      db.close()
    }
  }
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function openDb(dbPath = ':memory:'): OrchestrationDb {
  const db = new OrchestrationDb(dbPath)
  dbs.push(db)
  return db
}

function seedTaskDispatch(db: OrchestrationDb, worktreeId = 'wt_review_1') {
  const run = db.runs.createRun({
    objective: 'review fixes',
    coordinatorHandle: formatOrcaSessionAddress(COORD_SESSION),
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: COORD_SESSION
  })
  const task = db.tasks.createTask({ spec: 'finish task', runId: run.id })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal session creator fixture for unit test.
    creator: {
      kind: 'session',
      orcaSessionId: COORD_SESSION,
      paneKey: null,
      terminalHandle: null
    } as never,
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: `term_${dispatch.id}`,
    paneKey: `pane_${dispatch.id}`,
    processIncarnation: `inc_${dispatch.id}`,
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId,
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  return { run, task, dispatch }
}

const POLICY: BotWorkerFallbackPolicy = {
  enabled: true,
  candidates: [
    { agent: 'codex', model: 'model-a', effort: 'medium', quotaPool: 'pool-one' },
    { agent: 'codex', model: 'model-a', effort: 'high', quotaPool: 'pool-two' },
    { agent: 'antigravity', model: 'model-c', quotaPool: 'pool-c' },
    { agent: 'grok', quotaPool: 'pool-d' }
  ]
}

describe('PR 86754 independent review regressions', () => {
  it('P1-1: resolves Bot Home session caller workspace without invoking PTY showTerminal', async () => {
    const showTerminal = vi.fn(async () => {
      throw new Error('terminal_not_found')
    })
    const worktreeId = await resolveDispatchCallerWorktreeId(
      { showTerminal, getOrchestrationDispatchAuthority: () => null },
      formatOrcaSessionAddress(COORD_SESSION),
      {
        address: formatOrcaSessionAddress(COORD_SESSION),
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: COORD_SESSION,
        sessionId: COORD_SESSION,
        workspaceId: 'folder:bot_home_ws'
      }
    )
    expect(worktreeId).toBe('folder:bot_home_ws')
    expect(showTerminal).not.toHaveBeenCalled()
  })

  it('P1-2: allows local owner CLI for quota-pool config/reset while refusing worker, bot, teammate, peer, and paired CLI', () => {
    const mkCtx = (patch: Partial<RpcContext>): RpcContext =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext fixture exercising caller gate branches.
      ({
        caller: LOCAL_CLI_RPC_CALLER,
        callerScope: OWNER_RPC_CALLER_SCOPE,
        ...patch
      }) as RpcContext

    // Owner local CLI succeeds.
    expect(() => ownerConfigOrResetAllowed(mkCtx({}), 'refused')).not.toThrow()
    // Bot session token refused.
    expect(() => ownerConfigOrResetAllowed(mkCtx({}), 'refused', { botToken: 'tok_1' })).toThrow(
      'refused'
    )
    // Worker/chat orchestrationCaller refused.
    expect(() =>
      ownerConfigOrResetAllowed(
        mkCtx({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal session caller fixture.
          orchestrationCaller: {
            address: formatOrcaSessionAddress(COORD_SESSION),
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: COORD_SESSION,
            sessionId: COORD_SESSION,
            workspaceId: 'wt_1'
          } as never
        }),
        'refused'
      )
    ).toThrow('refused')
    // Teammate share scope refused.
    expect(() =>
      ownerConfigOrResetAllowed(
        mkCtx({ callerScope: { kind: 'bot-share', botId: 'b', accountId: 'a' } }),
        'refused'
      )
    ).toThrow('refused')
    // Paired CLI agent refused.
    expect(() =>
      ownerConfigOrResetAllowed(
        mkCtx({ caller: { kind: 'paired-device', deviceId: 'd1', agent: true } }),
        'refused'
      )
    ).toThrow('refused')
  })

  it('P1-3: aborts without retiring or launching when Stop or policy disable happens during async probe', async () => {
    const db = openDb()
    const { task, dispatch } = seedTaskDispatch(db)
    db.workerCheckpoints.recordCheckpoint(
      {
        taskId: task.id,
        worktreeId: 'wt_review_1',
        dispatchId: dispatch.id,
        completedSteps: ['step'],
        pendingChanges: [],
        verification: [],
        externalEffects: [
          {
            kind: 'pull_request',
            target: 'origin/feat/demo',
            status: 'uncertain',
            observedAt: new Date(BASE_NOW).toISOString()
          }
        ]
      },
      BASE_NOW
    )

    let releaseProbe!: () => void
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve
    })
    const launches: LaunchSuccessorRequest[] = []
    let policyEnabled = true

    const recoveryPromise = recoverWorkerFromQuotaExhaustion(
      {
        taskId: task.id,
        dispatchId: dispatch.id,
        turnKey: 'turn-race-stop',
        scopeId: 'bot_1',
        interruptedAgent: 'codex',
        interruptedModel: 'model-a',
        interruptedEffort: 'medium',
        permissionMode: 'full-access',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${dispatch.id}`
      },
      {
        getDb: () => db,
        runtimeEpoch: 'ep-1',
        now: () => BASE_NOW,
        resolvePolicy: () => ({ ...POLICY, enabled: policyEnabled }),
        reconcileExternalEffect: async () => {
          await probeGate
          return { status: 'not_started', note: 'clear' }
        },
        launchSuccessor: async (req) => {
          launches.push(req)
          return { kind: 'ready', dispatchId: 'ctx_should_not_exist' }
        }
      }
    )

    // While PR probe is suspended, disable fallback policy and verify no launch happens.
    policyEnabled = false
    releaseProbe()
    const outcome = await recoveryPromise
    expect(outcome.kind).toBe('paused_no_safe_candidate')
    expect(launches).toHaveLength(0)
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.capability_revoked_at).toBeNull()
    expect(db.workerRecoveries.hasBlockingRecoveryForDispatch(dispatch.id)).toBe(true)
  })

  it('P1-4: replays the exact same eventKey safely across all 3 crash-restart cut points', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-replay-'))
    dirs.push(dir)
    const dbPath = path.join(dir, 'orchestration.db')

    // Cut 1: crashed right after claim (before retire).
    const db1 = openDb(dbPath)
    const s1 = seedTaskDispatch(db1)
    const key1 = `${s1.dispatch.id}:same-turn-1`
    db1.workerRecoveries.tryClaimRecovery({
      eventKey: key1,
      taskId: s1.task.id,
      dispatchId: s1.dispatch.id,
      scopeId: 'bot_1',
      runtimeEpoch: 'old-epoch',
      now: BASE_NOW
    })
    db1.close()
    const db1b = openDb(dbPath)
    const launches1: string[] = []
    const res1 = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: s1.task.id,
        dispatchId: s1.dispatch.id,
        turnKey: 'same-turn-1',
        scopeId: 'bot_1',
        interruptedAgent: 'codex',
        interruptedModel: 'model-a',
        interruptedEffort: 'medium',
        permissionMode: 'full-access',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${s1.dispatch.id}`
      },
      {
        getDb: () => db1b,
        runtimeEpoch: 'new-epoch',
        now: () => BASE_NOW + 1000,
        resolvePolicy: () => POLICY,
        retireInterruptedAttempt: async (id, reason) =>
          retireExhaustedDispatchForSuccessor(db1b, id, reason, BASE_NOW + 1000),
        launchSuccessor: async () => {
          launches1.push('one')
          return { kind: 'ready', dispatchId: 'ctx_cut1_succ' }
        }
      }
    )
    expect(res1.kind).toBe('resumed')
    expect(launches1).toHaveLength(1)
    db1b.close()

    // Cut 2: crashed after old dispatch retired (no successor persisted yet).
    const db2 = openDb(path.join(dir, 'cut2.db'))
    const s2 = seedTaskDispatch(db2)
    db2.workerRecoveries.tryClaimRecovery({
      eventKey: `${s2.dispatch.id}:same-turn-2`,
      taskId: s2.task.id,
      dispatchId: s2.dispatch.id,
      scopeId: 'bot_1',
      runtimeEpoch: 'old-epoch',
      now: BASE_NOW
    })
    retireExhaustedDispatchForSuccessor(db2, s2.dispatch.id, 'quota', BASE_NOW)
    db2.close()
    const db2b = openDb(path.join(dir, 'cut2.db'))
    const launches2: string[] = []
    const res2 = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: s2.task.id,
        dispatchId: s2.dispatch.id,
        turnKey: 'same-turn-2',
        scopeId: 'bot_1',
        interruptedAgent: 'codex',
        interruptedModel: 'model-a',
        interruptedEffort: 'medium',
        permissionMode: 'full-access',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${s2.dispatch.id}`
      },
      {
        getDb: () => db2b,
        runtimeEpoch: 'new-epoch',
        now: () => BASE_NOW + 1000,
        resolvePolicy: () => POLICY,
        launchSuccessor: async () => {
          launches2.push('two')
          return { kind: 'ready', dispatchId: 'ctx_cut2_succ' }
        }
      }
    )
    expect(res2.kind).toBe('resumed')
    expect(launches2).toHaveLength(1)
    db2b.close()

    // Cut 3: crashed after successor persisted (before finalizeRecovery).
    const db3Path = path.join(dir, 'cut3.db')
    const db3 = openDb(db3Path)
    const s3 = seedTaskDispatch(db3)
    const key3 = `${s3.dispatch.id}:same-turn-3`
    db3.workerRecoveries.tryClaimRecovery({
      eventKey: key3,
      taskId: s3.task.id,
      dispatchId: s3.dispatch.id,
      scopeId: 'bot_1',
      runtimeEpoch: 'old-epoch',
      now: BASE_NOW
    })
    retireExhaustedDispatchForSuccessor(db3, s3.dispatch.id, 'quota', BASE_NOW)
    const { dispatch: succDispatch } = db3.workerStarts.createStartingWorkerDispatch({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal session creator fixture.
      creator: {
        kind: 'session',
        orcaSessionId: COORD_SESSION,
        paneKey: null,
        terminalHandle: null
      } as never,
      maxDepth: 10,
      taskId: s3.task.id,
      retryOf: s3.dispatch.id,
      startOptions: { agent: 'antigravity' }
    })
    db3.close()
    // Startup repair runs inside openDb and reconciles the claiming row to succDispatch.
    const db3b = openDb(db3Path)
    expect(db3b.workerRecoveries.getByEventKey(key3)?.status).toBe('resumed')
    expect(db3b.workerRecoveries.getByEventKey(key3)?.successorDispatchId).toBe(succDispatch.id)
  })

  it('P1-5: preserves uncertain effects and canonical worktree across partial checkpoint updates', () => {
    const db = openDb()
    const { task, dispatch } = seedTaskDispatch(db)
    db.workerCheckpoints.recordCheckpoint(
      {
        taskId: task.id,
        worktreeId: 'id:wt_review_1',
        dispatchId: dispatch.id,
        completedSteps: ['done-1'],
        pendingChanges: ['a.ts'],
        verification: [],
        externalEffects: [
          {
            kind: 'git_push',
            target: 'origin/feat/demo',
            status: 'uncertain',
            reference: FULL_SHA_A,
            observedAt: new Date(BASE_NOW).toISOString()
          }
        ]
      },
      BASE_NOW
    )
    const rev2 = db.workerCheckpoints.recordCheckpoint(
      {
        taskId: task.id,
        summary: 'progress note only',
        completedSteps: [],
        pendingChanges: [],
        verification: [],
        externalEffects: []
      },
      BASE_NOW + 1000
    )
    expect(rev2.revision).toBe(2)
    expect(rev2.worktreeId).toBe('wt_review_1')
    expect(rev2.externalEffects).toHaveLength(1)
    expect(rev2.externalEffects[0].status).toBe('uncertain')
    expect(db.workerCheckpoints.getLatestCheckpointForWorktree('id:wt_review_1')?.revision).toBe(2)
    expect(db.workerCheckpoints.getLatestCheckpoint(task.id)?.revision).toBe(2)
  })

  it('P1-6: uses push URL, exact refs/heads match, reverse ancestry, and exact GitHub repo/head/base/OPEN filtering', async () => {
    const commandsSeen: string[] = []
    const runner: CommandRunner = async (cmd, args) => {
      commandsSeen.push(`${cmd} ${args.join(' ')}`)
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return { exitCode: 0, stdout: `${FULL_SHA_A}\n`, stderr: '' }
      }
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return { exitCode: 0, stdout: 'feat/worker-quota-pool-resume\n', stderr: '' }
      }
      if (cmd === 'git' && args[0] === 'remote' && args[2] === '--push') {
        return { exitCode: 0, stdout: 'https://github.com/fork-owner/orca.git\n', stderr: '' }
      }
      if (cmd === 'git' && args[0] === 'ls-remote') {
        // Return a different branch sharing the same suffix; must NOT falsely confirm!
        if (args[3] === 'refs/heads/worker-quota-pool-resume') {
          return {
            exitCode: 0,
            stdout: `${FULL_SHA_A}\trefs/heads/feat/worker-quota-pool-resume\n`,
            stderr: ''
          }
        }
        return {
          exitCode: 0,
          stdout: `${FULL_SHA_B}\trefs/heads/feat/worker-quota-pool-resume\n`,
          stderr: ''
        }
      }
      if (cmd === 'git' && args[0] === 'merge-base') {
        // Remote (B) is ahead containing expected (A): forward fails (1), reverse succeeds (0).
        if (args[2] === FULL_SHA_B && args[3] === FULL_SHA_A) {
          return { exitCode: 1, stdout: '', stderr: '' }
        }
        if (args[2] === FULL_SHA_A && args[3] === FULL_SHA_B) {
          return { exitCode: 0, stdout: '', stderr: '' }
        }
      }
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              number: 99,
              url: 'https://github.com/upstream/orca/pull/99',
              state: 'CLOSED',
              isDraft: false,
              headRefName: 'feat/demo',
              baseRefName: 'main',
              headRepositoryOwner: { login: 'fork-owner' }
            }
          ]),
          stderr: ''
        }
      }
      return { exitCode: 1, stdout: '', stderr: 'unexpected' }
    }
    const reconciler = createDefaultExternalEffectReconciler({
      resolveWorktreePath: async () => '/tmp/fake-wt',
      runCommand: runner
    })
    const ctx = { taskId: 't1', worktreeId: 'wt1', dispatchId: 'd1' }

    const suffixMiss = await reconciler(
      {
        kind: 'git_push',
        target: 'origin/worker-quota-pool-resume',
        status: 'uncertain',
        reference: FULL_SHA_A,
        observedAt: new Date(BASE_NOW).toISOString()
      },
      ctx
    )
    expect(suffixMiss.status).toBe('not_started')
    expect(
      commandsSeen.some((c) =>
        c.includes('ls-remote --heads https://github.com/fork-owner/orca.git')
      )
    ).toBe(true)

    const reverseAnc = await reconciler(
      {
        kind: 'git_push',
        target: 'origin/feat/worker-quota-pool-resume',
        status: 'uncertain',
        reference: FULL_SHA_A,
        observedAt: new Date(BASE_NOW).toISOString()
      },
      ctx
    )
    expect(reverseAnc.status).toBe('confirmed')

    const closedPr = await reconciler(
      {
        kind: 'pull_request',
        target: 'upstream/orca#main<-fork-owner:feat/demo',
        status: 'uncertain',
        observedAt: new Date(BASE_NOW).toISOString()
      },
      ctx
    )
    expect(closedPr.status).toBe('uncertain')
    expect(
      commandsSeen.some(
        (c) =>
          c.includes('--repo upstream/orca') &&
          c.includes('--head fork-owner:feat/demo') &&
          c.includes('--base main')
      )
    ).toBe(true)
  })

  it('P1-7 & P2-2: fails closed on unknown/pending permission and exact effort pool ambiguity', () => {
    expect(resolvePreservedPermissionMode(undefined, 'antigravity').ok).toBe(false)
    expect(
      resolvePreservedPermissionMode('ask', 'antigravity', { acquisitionPending: true }).ok
    ).toBe(false)
    expect(resolveWorkerQuotaPoolStrict(POLICY, 'codex', 'model-a', 'high')).toEqual({
      ok: true,
      poolId: 'pool-two',
      matchedBy: 'exact'
    })
    expect(resolveWorkerQuotaPoolStrict(POLICY, 'codex', 'model-a', undefined).ok).toBe(false)
  })

  it('P2-1: skips unavailable candidate and reports failed or outcome_unknown receipts honestly', async () => {
    const db = openDb()
    const { task, dispatch } = seedTaskDispatch(db)
    const tried: string[] = []
    const resumed = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: task.id,
        dispatchId: dispatch.id,
        turnKey: 'turn-skip',
        scopeId: 'bot_1',
        interruptedAgent: 'codex',
        interruptedModel: 'model-a',
        interruptedEffort: 'medium',
        permissionMode: 'full-access',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${dispatch.id}`
      },
      {
        getDb: () => db,
        runtimeEpoch: 'ep-1',
        now: () => BASE_NOW,
        resolvePolicy: () => POLICY,
        launchSuccessor: async (req): Promise<LaunchSuccessorResult> => {
          tried.push(req.candidate.agent)
          if (req.candidate.agent !== 'grok') {
            return { kind: 'unavailable', reason: 'CLI not installed' }
          }
          return { kind: 'ready', dispatchId: 'ctx_grok_ok' }
        }
      }
    )
    expect(tried).toEqual(['codex', 'antigravity', 'grok'])
    expect(resumed.kind).toBe('resumed')

    const db2 = openDb()
    const s2 = seedTaskDispatch(db2)
    const failedOutcome = await recoverWorkerFromQuotaExhaustion(
      {
        taskId: s2.task.id,
        dispatchId: s2.dispatch.id,
        turnKey: 'turn-fail-receipt',
        scopeId: 'bot_1',
        interruptedAgent: 'codex',
        interruptedModel: 'model-a',
        interruptedEffort: 'medium',
        permissionMode: 'full-access',
        failureKind: 'usageLimitReached',
        fromHandle: `term_${s2.dispatch.id}`
      },
      {
        getDb: () => db2,
        runtimeEpoch: 'ep-1',
        now: () => BASE_NOW,
        resolvePolicy: () => POLICY,
        launchSuccessor: async () => ({
          kind: 'failed',
          dispatchId: 'ctx_failed_start',
          reason: 'spawn crashed'
        })
      }
    )
    expect(failedOutcome.kind).toBe('paused_no_safe_candidate')
    expect(db2.workerRecoveries.getLatestForTask(s2.task.id)?.status).toBe('paused_no_candidate')
  })

  it('P2-3 & P2-4: fails closed on remote worktree/connectionId and validates checkpoint task/dispatch/worktree bindings', async () => {
    const db = openDb()
    const { task, dispatch } = seedTaskDispatch(db, 'wt_review_1')
    const hook = createWorkerQuotaRecoveryRuntimeHook({
      getDb: () => db,
      runtimeEpoch: 'ep-1',
      getBots: () => [
        {
          id: 'bot_1',
          name: 'Bot',
          hostId: 'local',
          folder: 'bot',
          folderWorkspaceId: 'folder_home',
          agent: 'codex',
          avatar: null,
          paused: false,
          notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
          members: [],
          slack: null,
          linear: null,
          github: null,
          chatSessionId: COORD_SESSION,
          workerFallback: POLICY,
          createdAt: BASE_NOW,
          updatedAt: BASE_NOW
        }
      ],
      getDisabledAgents: () => [],
      resolveWorktreeTarget: async () => ({ path: '/remote/path', connectionId: 'ssh:host-1' }),
      launchSuccessor: async () => ({ kind: 'ready', dispatchId: 'ctx_never' })
    })
    const remoteOutcome = await hook({
      taskId: task.id,
      dispatchId: dispatch.id,
      turnKey: 'turn-remote',
      scopeId: 'bot_1',
      worktreeId: 'wt_review_1',
      interruptedAgent: 'codex',
      interruptedModel: 'model-a',
      interruptedEffort: 'medium',
      permissionMode: 'full-access',
      failureKind: 'usageLimitReached',
      fromHandle: `term_${dispatch.id}`
    })
    expect(remoteOutcome?.kind).toBe('paused_no_safe_candidate')

    const recordMethod = ORCHESTRATION_WORKER_RECOVERY_METHODS.find(
      (m) => m.name === 'orchestration.checkpointRecord'
    )!
    expect(() =>
      recordMethod.handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal checkpoint payload for binding refusal test.
        {
          taskId: task.id,
          dispatchId: dispatch.id,
          worktreeId: 'wt_WRONG',
          completedSteps: [],
          pendingChanges: [],
          verification: [],
          externalEffects: []
        } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime fixture exposing getOrchestrationDb.
        { runtime: { getOrchestrationDb: () => db } } as never
      )
    ).toThrow(/does not match Dispatch/)
  })
})
