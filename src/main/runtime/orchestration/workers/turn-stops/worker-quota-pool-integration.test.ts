import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../../db/orchestration-db'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import {
  captureWorktreeCheckpointFacts,
  createDefaultExternalEffectReconciler,
  type PullRequestProbe
} from './worker-external-effect-reconcilers'
import type { LaunchSuccessorRequest } from './worker-quota-pool-recovery'
import { createWorkerQuotaRecoveryRuntimeHook } from './worker-quota-pool-runtime'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { JournalRequestFailureSnapshot } from '../../../../native-chat/agent-session-journal/request-failures/journal-sql-request-failure-read'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'

const BASE_NOW = Date.parse('2026-12-27T12:00:00.000Z')
const HOUR_MS = 60 * 60 * 1000
const COORD_SESSION = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
const WORKER_SESSION = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
const BOT_HOME_WS = 'folder_bot_home_1'

const tempDirs: string[] = []
const openDbs: OrchestrationDb[] = []
const handles: string[] = []

afterEach(() => {
  setStructuredAgentSessionHost(null)
  while (handles.length > 0) {
    const h = handles.pop()
    if (h) {
      structuredWorkerIdentities.forget(h)
    }
  }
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

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function createTempGitRepoWithRemote() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'orca-quota-git-'))
  tempDirs.push(root)
  const remoteDir = path.join(root, 'remote.git')
  const workDir = path.join(root, 'work')
  execFileSync('git', ['init', '--bare', remoteDir])
  execFileSync('git', ['init', '-b', 'feat/worker-test', workDir])
  git(workDir, 'config', 'user.email', 'test@example.com')
  git(workDir, 'config', 'user.name', 'Test User')
  writeFileSync(path.join(workDir, 'README.md'), 'initial\n')
  git(workDir, 'add', 'README.md')
  git(workDir, 'commit', '-m', 'init')
  git(workDir, 'remote', 'add', 'origin', remoteDir)
  git(workDir, 'push', '-u', 'origin', 'feat/worker-test')
  const initialSha = git(workDir, 'rev-parse', 'HEAD')
  return { root, remoteDir, workDir, initialSha }
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot_alpha',
    name: 'Alpha',
    hostId: 'local',
    folder: 'alpha',
    folderWorkspaceId: BOT_HOME_WS,
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: COORD_SESSION,
    workerFallback: {
      enabled: true,
      candidates: [
        { agent: 'codex', model: 'shared-model-a', quotaPool: 'shared-pool-1' },
        { agent: 'codex', model: 'shared-model-b', quotaPool: 'shared-pool-1' },
        { agent: 'antigravity', model: 'ind-model-c', quotaPool: 'ind-pool-c' },
        { agent: 'grok', quotaPool: 'ind-pool-d' }
      ]
    },
    createdAt: BASE_NOW,
    updatedAt: BASE_NOW,
    ...overrides
  }
}

function makeRequest(
  sessionId: string,
  turnId: string,
  failureKind:
    | 'usageLimitReached'
    | 'providerUnavailable'
    | 'notSignedIn'
    | 'providerResponseFailed',
  resetsAt?: number
): StructuredAgentSessionRequestFailure {
  const fact =
    failureKind === 'usageLimitReached'
      ? agentSessionFailureFact('usageLimitReached', {
          usageLimit: resetsAt !== undefined ? { resetsAt } : {}
        })
      : agentSessionFailureFact(failureKind)
  const words = agentSessionFailureWords(fact, { agentName: 'Codex', surface: 'row' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal journal fixture supplying only fields read by readChatRequestFailure.
  const snapshot = {
    sessionId,
    cursor: { sessionId, generation: 'g1', seq: 1 },
    items: [
      {
        itemId: turnId,
        body: { kind: 'turn', state: 'completed', outcome: 'failure', startedAt: BASE_NOW - 100 }
      },
      {
        itemId: `status-${turnId}`,
        turnScope: { kind: 'turn', turnItemId: turnId },
        body: { kind: 'status', tone: 'error', text: words.text, failure: fact }
      }
    ],
    submissions: [],
    quotaStop: resetsAt !== undefined ? { resetsAt, retries: [] } : undefined
  } as unknown as JournalRequestFailureSnapshot
  const ac = new AbortController()
  return {
    sessionId,
    agent: 'codex',
    kind: 'turn',
    id: turnId,
    outcome: 'failure',
    turn: {
      superseded: ac.signal,
      runIfCurrent: async (fn) => {
        await fn()
      }
    },
    read: async () => snapshot
  }
}

function installFakeStructuredHost(
  permissionMode: 'ask' | 'accept-edits' | 'full-access' | 'own' = 'full-access'
) {
  const records = new Map<
    string,
    {
      sessionId: string
      provider: string
      permissionMode: string
      location: { workspaceId: string }
    }
  >()
  records.set(COORD_SESSION, {
    sessionId: COORD_SESSION,
    provider: 'codex',
    permissionMode: 'accept-edits',
    location: { workspaceId: folderWorkspaceKey(BOT_HOME_WS) }
  })
  records.set(WORKER_SESSION, {
    sessionId: WORKER_SESSION,
    provider: 'codex',
    permissionMode,
    location: { workspaceId: 'wt_repo_1' }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host fixture supplying only the store and usage-limit methods read during escalation.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getRecord: (id: string) => records.get(id) ?? null,
        getConversation: (id: string) => records.get(id) ?? null,
        listConversations: () => [...records.values()],
        listRecords: () => [...records.values()]
      }
    },
    readUsageLimitContinue: async () => null,
    usageLimitContinue: {
      awaitLimitSwitch: async () => 'stays',
      disposition: async () => 'none'
    }
  } as never)
}

function seedWorker(db: OrchestrationDb, worktreeId = 'wt_repo_1') {
  const handle = mintStructuredWorkerHandle()
  handles.push(handle)
  const paneKey = mintStructuredWorkerPaneKey(WORKER_SESSION)
  const incarnation = structuredWorkerProcessIncarnation(WORKER_SESSION)
  const run = db.runs.createRun({
    objective: 'ship feature',
    coordinatorHandle: `orca_session_id:${COORD_SESSION}`,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: COORD_SESSION
  })
  const task = db.tasks.createTask({ spec: 'finish task', runId: run.id })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: creator fixture provides session lineage fields consumed by createStartingWorkerDispatch.
  const creator = {
    kind: 'session',
    orcaSessionId: COORD_SESSION,
    paneKey: null,
    terminalHandle: null
  } as never
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator,
    maxDepth: 10,
    taskId: task.id,
    startOptions: {
      agent: 'codex',
      launch: { requested: { model: 'shared-model-a' }, effective: { model: 'shared-model-a' } }
    }
  })
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle,
    paneKey,
    processIncarnation: incarnation,
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId,
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  structuredWorkerIdentities.register({
    handle,
    paneKey,
    sessionId: WORKER_SESSION,
    processIncarnation: incarnation,
    agent: 'codex',
    worktreeId,
    hostScope: { kind: 'local', hostId: 'local' }
  })
  return { run, task, dispatch, handle }
}

describe('worker quota-pool host-level integration', () => {
  it('routes real escalateChatWorkerError through bot identity, git checkpoint, push/PR reconciliation, dispatch fencing, successor launch, and report', async () => {
    const repo = createTempGitRepoWithRemote()
    // Advance local HEAD and push it so remote matches (confirmed), while leaving a dirty pending file.
    writeFileSync(path.join(repo.workDir, 'done.ts'), 'export const done = true\n')
    git(repo.workDir, 'add', 'done.ts')
    git(repo.workDir, 'commit', '-m', 'add done.ts')
    const pushedSha = git(repo.workDir, 'rev-parse', 'HEAD')
    git(repo.workDir, 'push', 'origin', 'feat/worker-test')
    writeFileSync(path.join(repo.workDir, 'pending.ts'), 'export const wip = 1\n')

    const dbDir = mkdtempSync(path.join(os.tmpdir(), 'orca-quota-db-'))
    tempDirs.push(dbDir)
    const dbPath = path.join(dbDir, 'orchestration.db')
    const db = new OrchestrationDb(dbPath)
    openDbs.push(db)

    installFakeStructuredHost('full-access')
    const { run, task, dispatch } = seedWorker(db, 'wt_repo_1')
    const bot = makeBot()
    const launches: LaunchSuccessorRequest[] = []
    const prProbe: PullRequestProbe = async ({ branch }) => ({
      status: 'confirmed',
      reference: `https://example.test/pr/42?branch=${branch}`,
      note: 'PR #42 OPEN (draft)'
    })

    // Seed worker-recorded steps and uncertain push + PR effects.
    db.workerCheckpoints.recordCheckpoint(
      {
        taskId: task.id,
        worktreeId: 'wt_repo_1',
        dispatchId: dispatch.id,
        completedSteps: ['Implemented core module'],
        pendingChanges: [],
        verification: [{ command: 'pnpm tc:node', status: 'passed', summary: '0 errors' }],
        externalEffects: [
          {
            kind: 'git_push',
            target: 'origin/feat/worker-test',
            status: 'uncertain',
            reference: pushedSha,
            observedAt: new Date(BASE_NOW).toISOString()
          },
          {
            kind: 'pull_request',
            target: 'origin/feat/worker-test',
            status: 'uncertain',
            observedAt: new Date(BASE_NOW).toISOString()
          }
        ]
      },
      BASE_NOW
    )

    const hook = createWorkerQuotaRecoveryRuntimeHook({
      getDb: () => db,
      runtimeEpoch: 'runtime-host-1',
      getBots: () => [bot],
      getDisabledAgents: () => [],
      resolveWorktreePath: async () => repo.workDir,
      probePullRequest: prProbe,
      now: () => BASE_NOW,
      launchSuccessor: async (request) => {
        // Verify prior exhausted dispatch is ALREADY fenced and settled before successor starts!
        const priorDispatch = db.dispatches.getDispatchContextById(request.retryOfDispatchId)
        expect(priorDispatch?.status).toBe('failed')
        expect(priorDispatch?.capability_revoked_at).not.toBeNull()
        expect(priorDispatch?.consumer_generation).toBeGreaterThan(dispatch.consumer_generation)
        expect(db.workerDispatches.getWorkerDispatch(request.retryOfDispatchId)?.state).toBe(
          'abandoned'
        )
        launches.push(request)
        return { dispatchId: 'ctx_successor_live' }
      }
    })

    const deps = {
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: vi.fn(),
      recoverWorkerQuotaExhaustion: hook
    }

    await escalateChatWorkerError(
      makeRequest(WORKER_SESSION, 'turn-limit-1', 'usageLimitReached', BASE_NOW + 2 * HOUR_MS),
      deps
    )

    expect(launches, JSON.stringify(db.workerRecoveries.getLatestForTask(task.id))).toHaveLength(1)
    expect(launches[0].worktreeId).toBe('wt_repo_1')
    expect(launches[0].candidate.agent).toBe('antigravity')
    expect(launches[0].candidate.quotaPool).toBe('ind-pool-c')
    expect(launches[0].permissionMode).toBe('full-access')
    expect(launches[0].resumeBrief).toContain('Implemented core module')
    expect(launches[0].resumeBrief).toContain('pending.ts')
    expect(launches[0].resumeBrief).toContain('DO NOT repeat')
    expect(launches[0].resumeBrief).toContain(pushedSha)
    expect(launches[0].resumeBrief).toContain('https://example.test/pr/42?branch=feat/worker-test')

    // Coordinating bot and run coordinator remain unchanged.
    expect(bot.agent).toBe('codex')
    expect(db.runs.getRun(run.id)?.coordinator_orca_session_id).toBe(COORD_SESSION)

    // Report names exhausted pool and successor.
    const mailbox = dispatchReportMailbox(db, dispatch)
    const mail = db.inbox.getAllMessages(mailbox)
    expect(
      mail.some(
        (m) =>
          m.body.includes('shared-pool-1') &&
          m.body.includes('ind-pool-c') &&
          m.body.includes('ctx_successor_live')
      )
    ).toBe(true)

    // Simulate process restart + manual coordinator switch: state survives and is readable.
    db.close()
    const reopened = new OrchestrationDb(dbPath)
    openDbs.push(reopened)
    reopened.runBindings.bindRun({
      runId: run.id,
      coordinatorHandle: 'orca_session_id:manual-coord-2',
      coordinatorPaneKey: null
    })
    expect(reopened.workerQuotaPools.isPoolExhausted('bot_alpha', 'shared-pool-1', BASE_NOW)).toBe(
      true
    )
    const cp = reopened.workerCheckpoints.getLatestCheckpointForWorktree('wt_repo_1')
    expect(cp?.branch).toBe('feat/worker-test')
    expect(cp?.headSha).toBe(pushedSha)
    expect(cp?.dirty).toBe(true)
    expect(cp?.successor?.dispatchId).toBe('ctx_successor_live')
    expect(cp?.exhaustedPool?.poolId).toBe('shared-pool-1')
  })

  it('reconciles git push as not_started when unpushed, confirmed when pushed, and uncertain when diverged or unreachable', async () => {
    const repo = createTempGitRepoWithRemote()
    const reconciler = createDefaultExternalEffectReconciler({
      resolveWorktreePath: async () => repo.workDir
    })
    const ctx = { taskId: 'task_1', worktreeId: 'wt_1', dispatchId: 'ctx_1' }

    // 1. Unpushed local commit -> not_started (remote is ancestor).
    writeFileSync(path.join(repo.workDir, 'a.ts'), 'export const a = 1\n')
    git(repo.workDir, 'add', 'a.ts')
    git(repo.workDir, 'commit', '-m', 'local only')
    const localOnlySha = git(repo.workDir, 'rev-parse', 'HEAD')
    const unpushed = await reconciler(
      {
        kind: 'git_push',
        target: 'origin/feat/worker-test',
        status: 'uncertain',
        reference: localOnlySha,
        observedAt: new Date(BASE_NOW).toISOString()
      },
      ctx
    )
    expect(unpushed.status).toBe('not_started')

    // 2. Push commit -> confirmed.
    git(repo.workDir, 'push', 'origin', 'feat/worker-test')
    const pushed = await reconciler(
      {
        kind: 'git_push',
        target: 'origin/feat/worker-test',
        status: 'uncertain',
        reference: localOnlySha,
        observedAt: new Date(BASE_NOW).toISOString()
      },
      ctx
    )
    expect(pushed.status).toBe('confirmed')
    expect(pushed.reference).toBe(localOnlySha)

    // 3. Diverged/missing remote -> fail-closed uncertain.
    const unreachable = await reconciler(
      {
        kind: 'git_push',
        target: 'missing-remote/feat/worker-test',
        status: 'uncertain',
        observedAt: new Date(BASE_NOW).toISOString()
      },
      ctx
    )
    expect(unreachable.status).toBe('uncertain')

    // 4. Unsupported side effect kind -> fail-closed uncertain.
    const deploy = await reconciler(
      {
        kind: 'deploy',
        target: 'prod',
        status: 'uncertain',
        observedAt: new Date(BASE_NOW).toISOString()
      },
      ctx
    )
    expect(deploy.status).toBe('uncertain')

    // 5. Auto capture reads real git facts.
    const facts = await captureWorktreeCheckpointFacts(repo.workDir)
    expect(facts.branch).toBe('feat/worker-test')
    expect(facts.headSha).toBe(localOnlySha)
    expect(facts.dirty).toBe(false)
  })

  it('never exhausts pool or retires dispatch on non-quota failures via real event ingress', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    installFakeStructuredHost('full-access')
    const { dispatch } = seedWorker(db)
    const bot = makeBot()
    const launches: LaunchSuccessorRequest[] = []
    const hook = createWorkerQuotaRecoveryRuntimeHook({
      getDb: () => db,
      runtimeEpoch: 'runtime-1',
      getBots: () => [bot],
      getDisabledAgents: () => [],
      resolveWorktreePath: async () => null,
      launchSuccessor: async (req) => {
        launches.push(req)
        return { dispatchId: 'ctx_never' }
      }
    })
    const deps = {
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: vi.fn(),
      recoverWorkerQuotaExhaustion: hook
    }

    for (const kind of ['providerUnavailable', 'notSignedIn', 'providerResponseFailed'] as const) {
      await escalateChatWorkerError(makeRequest(WORKER_SESSION, `turn-${kind}`, kind), deps)
    }

    expect(launches).toHaveLength(0)
    expect(db.workerQuotaPools.listPools('bot_alpha', BASE_NOW)).toHaveLength(0)
    expect(db.workerRecoveries.listForTask(dispatch.task_id)).toHaveLength(0)
  })

  it('pauses safely on PR probe failure without retiring the exhausted dispatch', async () => {
    const repo = createTempGitRepoWithRemote()
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    installFakeStructuredHost('full-access')
    const { task, dispatch } = seedWorker(db)
    db.workerCheckpoints.recordCheckpoint(
      {
        taskId: task.id,
        worktreeId: 'wt_repo_1',
        dispatchId: dispatch.id,
        completedSteps: ['Ready to open PR'],
        pendingChanges: [],
        verification: [],
        externalEffects: [
          {
            kind: 'pull_request',
            target: 'origin/feat/worker-test',
            status: 'uncertain',
            observedAt: new Date(BASE_NOW).toISOString()
          }
        ]
      },
      BASE_NOW
    )

    const launches: LaunchSuccessorRequest[] = []
    const hook = createWorkerQuotaRecoveryRuntimeHook({
      getDb: () => db,
      runtimeEpoch: 'runtime-1',
      getBots: () => [makeBot()],
      getDisabledAgents: () => [],
      resolveWorktreePath: async () => repo.workDir,
      probePullRequest: async () => {
        throw new Error('provider network timeout')
      },
      launchSuccessor: async (req) => {
        launches.push(req)
        return { dispatchId: 'ctx_never' }
      }
    })

    await escalateChatWorkerError(
      makeRequest(WORKER_SESSION, 'turn-pr-timeout', 'usageLimitReached'),
      {
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: vi.fn(),
        recoverWorkerQuotaExhaustion: hook
      }
    )

    expect(launches).toHaveLength(0)
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.capability_revoked_at).toBeNull()
    expect(db.workerRecoveries.getLatestForTask(task.id)?.status).toBe('paused_uncertain')
  })

  it('fences concurrent escalateChatWorkerError events so only one successor is launched', async () => {
    const repo = createTempGitRepoWithRemote()
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    installFakeStructuredHost('full-access')
    const { task, dispatch } = seedWorker(db)
    const launches: LaunchSuccessorRequest[] = []
    const hook = createWorkerQuotaRecoveryRuntimeHook({
      getDb: () => db,
      runtimeEpoch: 'runtime-race-1',
      getBots: () => [makeBot()],
      getDisabledAgents: () => [],
      resolveWorktreePath: async () => repo.workDir,
      now: () => BASE_NOW,
      launchSuccessor: async (req) => {
        await new Promise((resolve) => setTimeout(resolve, 25))
        launches.push(req)
        return { dispatchId: 'ctx_race_winner' }
      }
    })
    const deps = {
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: vi.fn(),
      recoverWorkerQuotaExhaustion: hook
    }

    await Promise.all([
      escalateChatWorkerError(
        makeRequest(WORKER_SESSION, 'turn-race-1', 'usageLimitReached', BASE_NOW + HOUR_MS),
        deps
      ),
      escalateChatWorkerError(
        makeRequest(WORKER_SESSION, 'turn-race-2', 'usageLimitReached', BASE_NOW + HOUR_MS),
        deps
      )
    ])

    expect(launches).toHaveLength(1)
    expect(db.workerRecoveries.listForTask(task.id)).toHaveLength(1)
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.capability_revoked_at).not.toBeNull()
  })

  it('fails closed on own permission mode via real event ingress without retiring dispatch', async () => {
    const repo = createTempGitRepoWithRemote()
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    installFakeStructuredHost('own')
    const { task, dispatch } = seedWorker(db)
    const launches: LaunchSuccessorRequest[] = []
    const hook = createWorkerQuotaRecoveryRuntimeHook({
      getDb: () => db,
      runtimeEpoch: 'runtime-perm-1',
      getBots: () => [makeBot()],
      getDisabledAgents: () => [],
      resolveWorktreePath: async () => repo.workDir,
      now: () => BASE_NOW,
      launchSuccessor: async (req) => {
        launches.push(req)
        return { dispatchId: 'ctx_never' }
      }
    })

    await escalateChatWorkerError(
      makeRequest(WORKER_SESSION, 'turn-perm-1', 'usageLimitReached', BASE_NOW + HOUR_MS),
      {
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: vi.fn(),
        recoverWorkerQuotaExhaustion: hook
      }
    )

    expect(launches).toHaveLength(0)
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.capability_revoked_at).toBeNull()
    expect(db.workerRecoveries.getLatestForTask(task.id)?.status).toBe('paused_no_candidate')
  })

  it('pauses safely when all pools are exhausted and resumes eligibility after manual pool reset', async () => {
    const repo = createTempGitRepoWithRemote()
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    installFakeStructuredHost('full-access')
    const bot = makeBot()
    const { task, dispatch } = seedWorker(db)

    // Pre-exhaust both remaining independent pools.
    for (const poolId of ['ind-pool-c', 'ind-pool-d']) {
      db.workerQuotaPools.markExhausted({
        scopeId: bot.id,
        poolId,
        reason: 'usageLimitReached',
        resetsAtMs: BASE_NOW + 3 * HOUR_MS,
        now: BASE_NOW
      })
    }

    const launches: LaunchSuccessorRequest[] = []
    const hook = createWorkerQuotaRecoveryRuntimeHook({
      getDb: () => db,
      runtimeEpoch: 'runtime-exhausted-1',
      getBots: () => [bot],
      getDisabledAgents: () => [],
      resolveWorktreePath: async () => repo.workDir,
      now: () => BASE_NOW,
      launchSuccessor: async (req) => {
        launches.push(req)
        return { dispatchId: 'ctx_after_reset' }
      }
    })
    const deps = {
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: vi.fn(),
      recoverWorkerQuotaExhaustion: hook
    }

    await escalateChatWorkerError(
      makeRequest(WORKER_SESSION, 'turn-all-out', 'usageLimitReached', BASE_NOW + 2 * HOUR_MS),
      deps
    )
    expect(launches).toHaveLength(0)
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.capability_revoked_at).toBeNull()
    expect(db.workerRecoveries.getLatestForTask(task.id)?.status).toBe('paused_no_candidate')

    // Manual reactivation of ind-pool-c makes it eligible again on a new confirmed exhaustion event.
    expect(db.workerQuotaPools.reactivatePool(bot.id, 'ind-pool-c', BASE_NOW + 1000).state).toBe(
      'available'
    )
    await escalateChatWorkerError(
      makeRequest(WORKER_SESSION, 'turn-after-reset', 'usageLimitReached', BASE_NOW + 2 * HOUR_MS),
      deps
    )
    expect(launches).toHaveLength(1)
    expect(launches[0].candidate.quotaPool).toBe('ind-pool-c')
    expect(launches[0].candidate.agent).toBe('antigravity')
  })
})
