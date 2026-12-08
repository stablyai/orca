import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { pruneAutomationRuns } from '../../../shared/automations/history/automation-run-retention'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  createHostPRCache,
  HOST_PR_BACKFILL_TTL_MS,
  type HostPRBackfillWorktree
} from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import { repoIdsWithCachedOpenPR } from '../../github/pull-requests/refresh/host-pr-cache-read'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { sweepStoppedWorkerTerminals } from '../../runtime/orchestration/terminal-authority/release/stopped-worker-terminal-release'
import type { WorkerTerminalReleaseRuntime } from '../../runtime/orchestration/terminal-authority/release/worker-terminal-release-runtime'
import { observeTerminalWorkerExit } from '../../runtime/orchestration/workers/lifecycle/worker-exit-observation'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  buildBotAutomationIndex,
  evaluateBotWorkspaceEvidence,
  hasOpenOrUnverifiedReviewHold
} from './workspace-cleanup-bot-holds'
import { findBotCleanupPRBackfillIds } from './workspace-cleanup-bot-evidence-collection'
import { readBotOrchestrationSnapshot } from './workspace-cleanup-bot-orchestration'
import {
  checkPersistedChatDatabaseExists,
  createBotUsageLimitHoldChecker
} from './workspace-cleanup-bot-usage-limit'

const NOW = 1_800_000_000_000
const OLD = NOW - 10 * 24 * 60 * 60 * 1000
const repo: Repo = { id: 'r1', path: '/tmp/r1', displayName: 'app', badgeColor: '#000', addedAt: 0 }
const openDbs: OrchestrationDb[] = []
const tempDirs: string[] = []
const mkPR = (state: PRInfo['state'], url = 'https://github.com/o/a/pull/14', n = 14): PRInfo => ({
  number: n,
  title: 'PR',
  state,
  url,
  checksStatus: 'success',
  updatedAt: '',
  mergeable: 'UNKNOWN'
})
const mkSummary = (worktreeId: string, branch: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies all summary fields read by evaluators.
  ({
    workspaceKind: 'git',
    worktreeId,
    repoId: repo.id,
    path: worktreeId.split('::')[1] ?? '/tmp/wt',
    branch,
    isMainWorktree: false,
    isPinned: false,
    createdAt: OLD,
    lastActivityAt: OLD
  }) as unknown as RuntimeWorktreePsSummary
const botMeta = (extra: Partial<WorktreeMeta> = {}) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies botOwner and linkedPR.
  ({
    linkedPR: null,
    botOwner: { botId: 'b1', how: 'created', installationId: 'i1' },
    ...extra
  }) as unknown as WorktreeMeta

afterEach(() => {
  openDbs.splice(0).forEach((db) => db.close())
  tempDirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})

describe('bot workspace cleanup hold deadlocks', () => {
  it('refreshes stale unlinked closed PRs and separates ENOENT from FS errors on usage-limit DB probe', async () => {
    const wtId = 'r1::/tmp/wt-closed'
    const prCache: PersistedState['githubCache']['pr'] = {
      'r1::bot/closed': { data: mkPR('closed'), fetchedAt: 0 },
      'r1::bot/unpinned': { data: mkPR('closed', ''), fetchedAt: 0 },
      'r1::bot/merged': { data: mkPR('merged', 'https://github.com/o/a/pull/15', 15), fetchedAt: 0 }
    }
    expect([...repoIdsWithCachedOpenPR([repo], prCache)]).toEqual([])
    expect([...repoIdsWithCachedOpenPR([repo], prCache, { includeClosed: true })]).toEqual(['r1'])

    let cache: PersistedState['githubCache'] = { pr: { ...prCache }, issue: {} }
    let remote: PRInfo['state'] = 'closed'
    let now = NOW
    const meta = botMeta()
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getGitHubCache: () => cache,
      setGitHubCache: (next) => (cache = next),
      getWorktreeMeta: (id) => (id === wtId ? meta : undefined)
    })
    const mkWt = (id: string, branch: string): HostPRBackfillWorktree => ({
      id,
      repoId: 'r1',
      branch,
      head: 'a'.repeat(40),
      linkedPR: null,
      isMainWorktree: false
    })
    const readPR = vi.fn(async (target: Repo, branch: string, n: number) =>
      hostCache.record(
        target,
        branch,
        { kind: 'found', pr: mkPR(remote, undefined, n), fetchedAt: now },
        { linkedPRNumber: n }
      )
    )
    const hostCache = createHostPRCache({
      store: { getGitHubCache: () => cache, setGitHubCache: (next) => (cache = next) },
      listWorktrees: async () => ({
        worktrees: [
          mkWt(wtId, 'refs/heads/bot/closed'),
          mkWt('r1::/tmp/u', 'refs/heads/bot/unpinned')
        ],
        repos: [repo]
      }),
      readPR,
      now: () => now
    })
    const held = (at: number) =>
      hasOpenOrUnverifiedReviewHold({
        worktree: { branch: 'refs/heads/bot/closed', linkedPR: null },
        repo,
        prCache: cache.pr,
        now: at,
        readPrVerifiedAt: (r, b, n) => hostCache.verifiedAt?.(r, b, n)
      })
    expect(held(NOW)).toBe(true)

    const policy = {
      source: 'global' as const,
      rules: getDefaultWorkspaceCleanupRules(),
      inactiveActionSupported: false
    }
    const targetIds = findBotCleanupPRBackfillIds({
      summaries: [mkSummary(wtId, 'refs/heads/bot/closed')],
      repos: new Map([['r1', repo]]),
      policies: new Map([['r1', policy]]),
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies hostPRCache only.
      runtime: { hostPRCache: hostCache } as unknown as OrcaRuntimeService,
      preGit: {
        botHomeKeys: new Set(),
        automationIndex: buildBotAutomationIndex(store),
        orchestrationSnapshot: { status: 'absent' },
        potentialBotIds: new Set([wtId])
      },
      anyRuleEnabled: true,
      anyGeneralRuleEnabled: true,
      hasRepoOverride: false,
      alreadyBackfilledIds: [],
      now: NOW
    })
    expect(targetIds).toEqual([wtId])

    await hostCache.backfill({ wait: true })
    expect(readPR).not.toHaveBeenCalled()
    await hostCache.backfill({ wait: true, worktreeIds: targetIds, includeClosedUnlinked: true })
    expect(readPR).toHaveBeenCalledTimes(1)
    expect(held(NOW)).toBe(false)

    remote = 'open'
    now = NOW + HOST_PR_BACKFILL_TTL_MS + 1
    await hostCache.backfill({ wait: true, worktreeIds: targetIds, includeClosedUnlinked: true })
    expect(held(now)).toBe(true)

    const emptyDir = mkdtempSync(join(tmpdir(), 'orca-ul-empty-'))
    const dbDir = mkdtempSync(join(tmpdir(), 'orca-ul-db-'))
    tempDirs.push(emptyDir, dbDir)
    writeFileSync(join(dbDir, 'agent-session-domain.db'), '')
    const checkDb = (dir: string) =>
      createBotUsageLimitHoldChecker({
        store,
        getHost: () => null,
        getHostRefusal: () => null,
        hasPersistedChatDb: () => checkPersistedChatDatabaseExists(dir)
      }).checkWorkspace({ worktreeId: 'r1::/tmp/w', path: '/tmp/w', repo })
    expect(await checkDb(emptyDir)).toBe('none')
    expect(await checkDb(dbDir)).toBe('unverified')
    expect(await checkDb(join(dbDir, 'agent-session-domain.db', '\0bad'))).toBe('unverified')
  })

  it('preserves active/terminal runs on prune, unblocks pruned/deleted runs on ok storage, and fails closed on corrupt storage', () => {
    const mkRun = (id: string, status: AutomationRun['status'], t: number, pty?: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retention/holds read these fields only.
      ({
        id,
        automationId: 'a1',
        status,
        createdAt: t,
        scheduledFor: t,
        terminalPtyId: pty ?? null
      }) as AutomationRun
    const pruned = pruneAutomationRuns(
      [
        mkRun('active', 'dispatched', 1),
        mkRun('pty', 'completed', 2, 'p1'),
        mkRun('old', 'completed', 3),
        mkRun('n1', 'completed', 4),
        mkRun('n2', 'completed', 5)
      ],
      2
    )
    expect(pruned.map((r) => r.id)).toEqual(['active', 'pty', 'n1', 'n2'])

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holds read id, bot, workspaceMode, enabled.
    const botAuto = {
      id: 'a1',
      bot: { botId: 'b1' },
      workspaceMode: 'new_per_run',
      enabled: true
    } as unknown as Automation
    const meta = botMeta({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holds read origin/automationId/automationRunId.
      automationProvenance: {
        kind: 'created-by-automation',
        automationId: 'a1',
        automationRunId: 'old'
      } as never
    })
    const git = {
      clean: true,
      upstreamAhead: 0,
      upstreamBehind: 0,
      checkedAt: NOW,
      merge: { headInDefaultBranch: true, aheadOfDefault: 0 }
    }
    const evalWith = (autos: Automation[], runs: AutomationRun[] | 'throw' | 'missing') => {
      const store = partialRuntimeStore({
        getRepos: () => [repo],
        getWorktreeMeta: () => meta,
        listAutomations: () => autos,
        ...(runs === 'missing'
          ? {}
          : {
              listAutomationRuns: () => {
                if (runs === 'throw') {
                  throw new Error('corrupt')
                }
                return runs
              }
            })
      })
      return evaluateBotWorkspaceEvidence({
        summary: mkSummary('r1::/tmp/wt-auto', 'refs/heads/bot/task'),
        repo,
        store,
        prCache: {},
        botHomeKeys: new Set(),
        input: { reasons: [], blockers: [], lastActivityAt: OLD, git },
        automationIndex: buildBotAutomationIndex(store),
        orchestrationSnapshot: { status: 'absent' },
        botItemsHolds: { status: 'absent' },
        heldFileWorktreeIds: new Set(),
        isSharedFolderMember: false,
        ownInstallationId: 'i1',
        now: NOW
      })
    }

    expect(evalWith([botAuto], [mkRun('n1', 'completed', 4)])).toEqual({
      blockers: [],
      qualifiesForBotWorkspace: true
    })
    expect(evalWith([], [])).toEqual({ blockers: [], qualifiesForBotWorkspace: true })
    expect(evalWith([botAuto], [mkRun('old', 'dispatched', 1)]).blockers).toContain(
      'bot-work-active'
    )
    expect(evalWith([botAuto], 'throw').blockers).toContain('bot-storage-unverified')
    expect(evalWith([botAuto], 'missing').blockers).toContain('bot-storage-unverified')
  })

  it('releases exited stopped/abandoned worker terminals while preserving user_kept, user_owned, live, and retained succeeded rows', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    db.db.prepare(`INSERT INTO runs (id, objective) VALUES ('run-1', 'bot')`).run()
    const seed = (
      id: string,
      wt: string,
      i: string,
      st: 'abandoned' | 'succeeded',
      own = 'owned',
      rsn = 'user_requested'
    ) => {
      db.db
        .prepare(
          `INSERT INTO dispatch_contexts (id, run_id, task_id, status) VALUES (?, 'run-1', ?, ?)`
        )
        .run(id, `t_${id}`, st === 'succeeded' ? 'completed' : 'failed')
      db.db
        .prepare(
          `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle, effects) VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          id,
          st,
          wt,
          `term_${id}`,
          JSON.stringify([{ kind: 'worktree', id: wt, action: 'created_child' }])
        )
      db.db
        .prepare(
          `INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, process_incarnation, host_scope, ownership_state, release_state, retained_reason, updated_at) VALUES (?, ?, ?, ?, ?, ?, '{"kind":"local","hostId":"local"}', ?, 'retained', ?, datetime('now', '-2 minutes'))`
        )
        .run(`res_${id}`, id, id, wt, `term_${id}`, i, own, rsn)
      return `res_${id}`
    }

    const inc = (p: string, d: string) =>
      `pty-${p}:${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`
    const rows = [
      ['d-ab', 'r1::/tmp/wt-ab', inc('ab', '1'), 'abandoned', 'owned', 'user_requested'],
      ['d-uk', 'r1::/tmp/wt-uk', inc('uk', '2'), 'abandoned', 'owned', 'user_kept'],
      ['d-uo', 'r1::/tmp/wt-uo', inc('uo', '3'), 'abandoned', 'user_owned', 'user_takeover']
    ] as const
    const [resAb, resUk, resUo] = rows.map(([id, wt, i, st, own, rsn]) =>
      seed(id, wt, i, st, own, rsn)
    )
    for (const [id, , i] of rows) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exit path reads only getDb and notify.
      const deps = { getDb: () => db, notify: vi.fn() } as never
      observeTerminalWorkerExit(
        db,
        'e1',
        {
          handle: `term_${id}`,
          paneKey: undefined,
          processIncarnation: i,
          error: 'exited',
          options: { workerProcessExited: true },
          processExited: true,
          gone: { reason: 'exited', cause: 'exited', lastOutput: undefined }
        },
        deps
      )
    }
    expect(db.getWorkerTerminalResource(resAb)?.release_state).toBe('released')
    expect(db.getWorkerTerminalResource(resUk)?.retained_reason).toBe('user_kept')
    expect(db.getWorkerTerminalResource(resUo)?.ownership_state).toBe('user_owned')

    const incSl = inc('sl', '5')
    const [resSa, resSl, resSs] = [
      seed('d-sa', 'r1::/tmp/wt-sa', inc('sa', '4'), 'abandoned'),
      seed('d-sl', 'r1::/tmp/wt-sl', incSl, 'abandoned'),
      seed('d-ss', 'r1::/tmp/wt-ss', inc('ss', '6'), 'succeeded')
    ]
    await sweepStoppedWorkerTerminals(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep stub provides DB and liveness hooks.
      {
        getExistingOrchestrationDb: () => db,
        getExactWorkerProviderSession: () => null,
        inspectTerminalProcessIncarnationLiveness: async (i: string) =>
          i === incSl ? 'live' : 'exited'
      } as unknown as WorkerTerminalReleaseRuntime,
      () => false
    )
    expect(
      [resSa, resSl, resSs].map((r) => db.getWorkerTerminalResource(r)?.release_state)
    ).toEqual(['released', 'retained', 'retained'])

    const tlWt = 'r1::/tmp/wt-tl'
    const { dispatch: tl } = db.createStartingWorkerDispatch({
      taskId: db.createTask({ spec: tlWt, runId: 'run-1' }).id,
      startOptions: {},
      creator: { kind: 'system' },
      maxDepth: 4
    })
    db.recordWorkerStage({
      dispatchId: tl.id,
      stage: 'awaiting_agent',
      worktreeId: tlWt,
      effects: [{ kind: 'worktree', id: tlWt, action: 'created_child', createdAt: OLD }]
    })
    db.beginWorkerStop(tl.id, 'e1')
    db.settleWorkerStop(tl.id)
    expect(db.getWorkerDispatch(tl.id)?.stage).toBe('released')

    const wts = ['r1::/tmp/wt-ab', 'r1::/tmp/wt-sa', tlWt]
    const snap = readBotOrchestrationSnapshot({
      getOrchestrationDb: () => db,
      worktreeIds: wts,
      bots: []
    })
    expect(snap.status).toBe('ok')
    if (snap.status === 'ok') {
      expect(wts.map((id) => snap.byWorktreeId.get(id)?.hasActiveOrRetainedWorker)).toEqual([
        false,
        false,
        false
      ])
    }
  })
})
