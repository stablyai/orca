import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pruneAutomationRuns } from '../../../shared/automations/history/automation-run-retention'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getDefaultWorkspaceCleanupRules,
  withEveryRuleOff
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  createHostPRCache,
  HOST_PR_BACKFILL_TTL_MS
} from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import { repoIdsWithCachedOpenPR } from '../../github/pull-requests/refresh/host-pr-cache-read'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { sweepStoppedWorkerTerminals } from '../../runtime/orchestration/terminal-authority/release/stopped-worker-terminal-release'
import { observeTerminalWorkerExit } from '../../runtime/orchestration/workers/lifecycle/worker-exit-observation'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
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
const dbs: OrchestrationDb[] = []
const dirs: string[] = []
const pr = (state: PRInfo['state'], url = 'https://github.com/o/a/pull/14', number = 14) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies PR fields read by cache/holds.
  ({ number, state, url, title: 'PR', checksStatus: 'success', updatedAt: '' }) as PRInfo
const sum = (worktreeId: string, branch: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies summary fields read by evaluators.
  ({
    workspaceKind: 'git',
    worktreeId,
    repoId: 'r1',
    path: worktreeId.slice(4),
    branch,
    isMainWorktree: false,
    isPinned: false,
    createdAt: OLD,
    lastActivityAt: OLD
  }) as never
const botMeta = (extra = {}) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies botOwner and linkedPR.
  ({
    linkedPR: null,
    botOwner: { botId: 'b1', how: 'created', installationId: 'i1' },
    ...extra
  }) as never

afterEach(() => {
  dbs.splice(0).forEach((db) => db.close())
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})

describe('bot workspace cleanup hold deadlocks', () => {
  it('refreshes stale unlinked closed PRs for enabled repos only and separates ENOENT vs FS errors', async () => {
    const wtId = 'r1::/tmp/wt-closed'
    const prCache: Record<string, { data: PRInfo | null; fetchedAt: number }> = {
      'r1::bot/closed': { data: pr('closed'), fetchedAt: 0 },
      'r1::bot/unpinned': { data: pr('closed', ''), fetchedAt: 0 },
      'r1::bot/merged': { data: pr('merged', 'https://github.com/o/a/pull/15', 15), fetchedAt: 0 }
    }
    expect([...repoIdsWithCachedOpenPR([repo], prCache)]).toEqual([])
    expect([...repoIdsWithCachedOpenPR([repo], prCache, { includeClosed: true })]).toEqual(['r1'])

    let cache = { pr: { ...prCache }, issue: {} }
    let remote: PRInfo['state'] = 'closed'
    let now = NOW
    const meta = botMeta()
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getGitHubCache: () => cache,
      setGitHubCache: (next) => (cache = next),
      getWorktreeMeta: (id) => (id === wtId ? meta : undefined)
    })
    const readPR = vi.fn(async (t: Repo, b: string, n: number) =>
      hc.record(t, b, { kind: 'found', pr: pr(remote, undefined, n), fetchedAt: now })
    )
    const hc = createHostPRCache({
      store: { getGitHubCache: () => cache, setGitHubCache: (next) => (cache = next) },
      listWorktrees: async () => ({
        worktrees: [
          ['refs/heads/bot/closed', wtId],
          ['refs/heads/bot/unpinned', 'r1::/tmp/u']
        ].map(([branch, id]) => ({
          id,
          repoId: 'r1',
          branch,
          head: 'a'.repeat(40),
          linkedPR: null,
          isMainWorktree: false
        })),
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
        readPrVerifiedAt: (r, b, n) => hc.verifiedAt?.(r, b, n)
      })
    expect(held(NOW)).toBe(true)

    const rules = getDefaultWorkspaceCleanupRules()
    const pick = (r: typeof rules) =>
      findBotCleanupPRBackfillIds({
        summaries: [sum(wtId, 'refs/heads/bot/closed')],
        repos: new Map([['r1', repo]]),
        policies: new Map([
          ['r1', { source: 'global' as const, rules: r, inactiveActionSupported: false }]
        ]),
        store,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies hostPRCache only.
        runtime: { hostPRCache: hc } as never,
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
    expect([pick(withEveryRuleOff(rules)), pick(rules)]).toEqual([[], [wtId]])

    await hc.backfill({ wait: true })
    expect(readPR).not.toHaveBeenCalled()
    await hc.backfill({ wait: true, worktreeIds: [wtId], includeClosedUnlinked: true })
    expect([readPR.mock.calls.length, held(NOW)]).toEqual([1, false])

    remote = 'open'
    now = NOW + HOST_PR_BACKFILL_TTL_MS + 1
    await hc.backfill({ wait: true, worktreeIds: [wtId], includeClosedUnlinked: true })
    expect(held(now)).toBe(true)

    const [emptyDir, dbDir] = ['e-', 'd-'].map((p) => mkdtempSync(join(tmpdir(), `orca-ul-${p}`)))
    dirs.push(emptyDir, dbDir)
    writeFileSync(join(dbDir, 'agent-session-domain.db'), '')
    const probe = (dir: string) =>
      createBotUsageLimitHoldChecker({
        store,
        getHost: () => null,
        getHostRefusal: () => null,
        hasPersistedChatDb: () => checkPersistedChatDatabaseExists(dir)
      }).checkWorkspace({ worktreeId: 'r1::/tmp/w', path: '/tmp/w', repo })
    expect(
      await Promise.all([
        probe(emptyDir),
        probe(dbDir),
        probe(join(dbDir, 'agent-session-domain.db', '\0bad'))
      ])
    ).toEqual(['none', 'unverified', 'unverified'])
  })

  it('bounds reused-PTY run pruning, unblocks pruned/deleted runs on ok storage, and fails closed on corrupt storage', () => {
    const run = (id: string, status: string, t: number, pty?: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retention/holds read these fields only.
      ({
        id,
        automationId: 'a1',
        status,
        createdAt: t,
        scheduledFor: t,
        terminalPtyId: pty ?? null
      }) as never
    const pruned = pruneAutomationRuns(
      [
        run('active', 'dispatched', 1),
        ...Array.from({ length: 150 }, (_, i) => run(`r-${i}`, 'completed', i + 2, 'p1'))
      ],
      100
    )
    expect(pruned).toHaveLength(100)
    expect(pruned.map((r) => r.id)).toEqual(expect.arrayContaining(['active', 'r-149']))
    expect(pruned.map((r) => r.id)).not.toContain('r-0')

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holds read id, bot, workspaceMode, enabled.
    const botAuto = {
      id: 'a1',
      bot: { botId: 'b1' },
      workspaceMode: 'new_per_run',
      enabled: true
    } as never
    const meta = botMeta({
      automationProvenance: {
        kind: 'created-by-automation',
        automationId: 'a1',
        automationRunId: 'old'
      }
    })
    const git = {
      clean: true,
      upstreamAhead: 0,
      upstreamBehind: 0,
      checkedAt: NOW,
      merge: { headInDefaultBranch: true, aheadOfDefault: 0 }
    }
    const evalWith = (autos: never[], runs: never[] | 'throw' | 'missing') => {
      const store = partialRuntimeStore({
        getRepos: () => [repo],
        getWorktreeMeta: () => meta,
        listAutomations: () => autos,
        listAutomationRuns:
          runs === 'missing'
            ? undefined
            : () => {
                if (runs === 'throw') {
                  throw new Error('corrupt')
                }
                return runs
              }
      })
      return evaluateBotWorkspaceEvidence({
        summary: sum('r1::/tmp/wt-auto', 'refs/heads/bot/task'),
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
    expect([evalWith([botAuto], [run('n1', 'completed', 4)]), evalWith([], [])]).toEqual([
      { blockers: [], qualifiesForBotWorkspace: true },
      { blockers: [], qualifiesForBotWorkspace: true }
    ])
    expect([
      evalWith([botAuto], [run('old', 'dispatched', 1)]).blockers,
      evalWith([botAuto], 'throw').blockers,
      evalWith([botAuto], 'missing').blockers
    ]).toEqual([['bot-work-active'], ['bot-storage-unverified'], ['bot-storage-unverified']])
  })

  it('releases certified-exited stopped/abandoned worker terminals while preserving uncertified, user_kept, user_owned, live, and retained succeeded rows', async () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    db.db.exec(`INSERT INTO runs (id, objective) VALUES ('run-1', 'bot')`)
    const seed = (
      id: string,
      wt: string,
      i: string,
      st: 'abandoned' | 'succeeded',
      own = 'owned',
      rsn = 'user_requested'
    ) => {
      const fx = JSON.stringify([{ kind: 'worktree', id: wt, action: 'created_child' }])
      db.db.exec(`
        INSERT INTO dispatch_contexts (id, run_id, task_id, status) VALUES ('${id}', 'run-1', 't_${id}', '${st === 'succeeded' ? 'completed' : 'failed'}');
        INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle, effects) VALUES ('${id}', '${st}', '${wt}', 'term_${id}', '${fx}');
        INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, process_incarnation, host_scope, ownership_state, release_state, retained_reason, updated_at) VALUES ('res_${id}', '${id}', '${id}', '${wt}', 'term_${id}', '${i}', '{"kind":"local","hostId":"local"}', '${own}', 'retained', '${rsn}', datetime('now', '-2 minutes'));
      `)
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
    const fire = (id: string, i: string, certified: boolean) =>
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
          processDeathCertified: certified,
          gone: { reason: 'exited', cause: 'exited', lastOutput: undefined }
        },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exit path reads only getDb and notify.
        { getDb: () => db, notify: vi.fn() } as never
      )
    fire('d-ab', rows[0][2], false)
    expect(db.getWorkerTerminalResource(resAb)?.release_state).toBe('retained')
    for (const [id, , i] of rows) {
      fire(id, i, true)
    }
    expect([
      db.getWorkerTerminalResource(resAb)?.release_state,
      db.getWorkerTerminalResource(resUk)?.retained_reason,
      db.getWorkerTerminalResource(resUo)?.ownership_state
    ]).toEqual(['released', 'user_kept', 'user_owned'])

    const incSl = inc('sl', '5')
    const swept = [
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
      } as never,
      () => false
    )
    expect(swept.map((r) => db.getWorkerTerminalResource(r)?.release_state)).toEqual([
      'released',
      'retained',
      'retained'
    ])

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
    expect(
      snap.status === 'ok' && wts.map((id) => snap.byWorktreeId.get(id)?.hasActiveOrRetainedWorker)
    ).toEqual([false, false, false])
  })
})
