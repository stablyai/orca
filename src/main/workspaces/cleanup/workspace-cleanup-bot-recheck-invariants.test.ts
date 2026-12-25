import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from '../../sqlite/sync-database'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { composeWorktreeId } from '../../../shared/worktree/id'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  getDefaultWorkspaceCleanupRules,
  mergeWorkspaceCleanupRulesInput,
  withEveryRuleOff
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { buildHeldFileAncestorKeySet } from '../../bots/bot-item-file-path-containment'
import { readActiveBotItemCleanupHolds } from '../../bots/bot-items-cleanup-holds-read'
import { BotItemsStore } from '../../bots/bot-items-store'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import {
  createHostPRCache,
  HOST_PR_BACKFILL_TTL_MS
} from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import {
  buildBotAutomationIndex,
  evaluateBotWorkspaceEvidence,
  hasOpenOrUnverifiedReviewHold
} from './workspace-cleanup-bot-holds'
import { readBotOrchestrationSnapshot } from './workspace-cleanup-bot-orchestration'
import {
  createBotUsageLimitHoldChecker,
  type BotUsageLimitHoldHost
} from './workspace-cleanup-bot-usage-limit'
import { evaluateCleanupUsageLimitWait } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { withSidecarSnapshotQueue } from '../../filesystem/sidecar-snapshot-file'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'
import {
  readWorkspaceCleanupRunHistory,
  workspaceCleanupRunHistoryFile
} from './workspace-cleanup-run-history'

const NOW = 1_800_000_000_000
const OLD_ACTIVITY = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const openDbs: { close?: () => void }[] = []

installRealWorkerThreadChildProcesses()

function makePR(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 88,
    title: 'Bot PR',
    state: 'closed',
    url: 'https://github.com/org/repo-1/pull/88',
    checksStatus: 'success',
    updatedAt: '',
    mergeable: 'UNKNOWN',
    ...overrides
  }
}

function makeSummary(
  worktreeId: string,
  repoId: string,
  path: string,
  branch: string
): RuntimeWorktreePsSummary {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
  return {
    workspaceKind: 'git',
    worktreeId,
    repoId,
    path,
    displayName: 'wt',
    branch,
    isMainWorktree: false,
    isPinned: false,
    isActive: false,
    isArchived: false,
    lastActivityAt: OLD_ACTIVITY,
    unverifiableTerminalCount: 0,
    agents: []
  } as unknown as RuntimeWorktreePsSummary
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()!.close?.()
  }
})

describe('bot worktree auto-cleanup recheck and freshness invariants', () => {
  it('does not let historical bot ownership qualify a replacement human worktree at a reused path', () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.push({ close: () => db.close() })
    const worktreeId = 'repo-1::/tmp/reused-path'
    const effects = JSON.stringify([{ kind: 'worktree', id: worktreeId, action: 'created_child' }])
    db.db
      .prepare(
        `INSERT INTO runs (id, objective, coordinator_orca_session_id)
         VALUES ('run-bot', 'bot', 'orca-bot'), ('run-human', 'human', 'orca-human')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, status, origin_ref)
         VALUES ('disp-old-bot', 'run-bot', 'task-1', 'completed', 'bot-item:item-1'),
                ('disp-new-human', 'run-human', 'task-2', 'completed', NULL),
                ('disp-tie-bot', 'run-bot', 'task-3', 'completed', 'bot-item:item-2'),
                ('disp-tie-human', 'run-human', 'task-4', 'completed', NULL)`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, effects)
         VALUES ('disp-old-bot', 'stopped', ?, ?),
                ('disp-new-human', 'stopped', ?, ?),
                ('disp-tie-bot', 'stopped', 'repo-1::/tmp/tie-path', ?),
                ('disp-tie-human', 'stopped', 'repo-1::/tmp/tie-path', ?)`
      )
      .run(
        worktreeId,
        effects,
        worktreeId,
        effects,
        JSON.stringify([
          { kind: 'worktree', id: 'repo-1::/tmp/tie-path', action: 'created_child' }
        ]),
        JSON.stringify([{ kind: 'worktree', id: 'repo-1::/tmp/tie-path', action: 'created_child' }])
      )
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
          (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, release_state, ownership_state, created_at)
         VALUES
          ('res-old-bot', 'disp-old-bot', 'disp-old-bot', ?, 'term-1', 'released', 'released', '2026-10-01 00:00:00'),
          ('res-new-human', 'disp-new-human', 'disp-new-human', ?, 'term-2', 'released', 'released', '2026-10-02 00:00:00'),
          ('res-tie-bot', 'disp-tie-bot', 'disp-tie-bot', 'repo-1::/tmp/tie-path', 'term-3', 'released', 'released', '2026-10-03 00:00:00'),
          ('res-tie-human', 'disp-tie-human', 'disp-tie-human', 'repo-1::/tmp/tie-path', 'term-4', 'released', 'released', '2026-10-03 00:00:00')`
      )
      .run(worktreeId, worktreeId)

    const snapshot = readBotOrchestrationSnapshot({
      getOrchestrationDb: () => db,
      worktreeIds: [worktreeId, 'repo-1::/tmp/tie-path'],
      bots: [{ folderWorkspaceId: 'fw-bot' }],
      records: null
    })
    expect(snapshot.status).toBe('ok')
    if (snapshot.status !== 'ok') {
      return
    }
    const reusedEvidence = snapshot.byWorktreeId.get(worktreeId)!
    expect(reusedEvidence.botOwnedDispatch).toBe(false)
    expect(reusedEvidence.createdWorkerStartedAt).toBe(Date.parse('2026-10-02T00:00:00Z'))
    // Same-second tie between bot and non-bot dispatches fails closed.
    expect(snapshot.byWorktreeId.get('repo-1::/tmp/tie-path')!.botOwnedDispatch).toBe(false)

    const repo: Repo = {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const store = partialRuntimeStore({ getRepos: () => [repo] })
    const summary = {
      ...makeSummary(worktreeId, repo.id, '/tmp/reused-path', 'refs/heads/feat/human'),
      createdAt: Date.parse('2026-10-02T00:00:00Z')
    }
    const evaluated = evaluateBotWorkspaceEvidence({
      summary,
      repo,
      store,
      input: {
        reasons: [],
        blockers: [],
        lastActivityAt: OLD_ACTIVITY,
        git: {
          checkedAt: NOW,
          clean: true,
          upstreamAhead: 0,
          upstreamBehind: 0,
          merge: { aheadOfDefault: 0, headInDefaultBranch: true }
        }
      },
      prCache: {},
      botHomeKeys: new Set([folderWorkspaceKey('fw-bot')]),
      automationIndex: buildBotAutomationIndex(store),
      orchestrationSnapshot: snapshot,
      botItemsHolds: { status: 'absent' },
      heldFileWorktreeIds: new Set(),
      isSharedFolderMember: false,
      now: NOW
    })
    expect(evaluated.qualifiesForBotWorkspace).toBe(false)
  })

  it('holds expired closed PRs when refresh fails, allows freshly verified unchanged closed PRs, and handles store throws / undefined botWorkspaces', async () => {
    const repo: Repo = {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const closedPr = makePR()
    const expiredAt = NOW - HOST_PR_BACKFILL_TTL_MS - 60_000
    let githubCache: PersistedState['githubCache'] = {
      pr: {
        'repo-1::bot/closed-branch': { data: closedPr, fetchedAt: expiredAt }
      },
      issue: {}
    }
    const worktree = {
      branch: 'refs/heads/bot/closed-branch',
      linkedPR: 88
    }

    // 1. Expired closed PR with a failed refresh must fail closed (open-pr hold).
    const failedCache = createHostPRCache({
      store: {
        getGitHubCache: () => githubCache,
        setGitHubCache: (next) => {
          githubCache = next
        }
      },
      listWorktrees: async () => ({
        worktrees: [
          {
            id: 'repo-1::/tmp/wt-closed',
            repoId: repo.id,
            branch: 'refs/heads/bot/closed-branch',
            head: 'abc123',
            linkedPR: 88,
            isMainWorktree: false
          }
        ],
        repos: [repo]
      }),
      readPR: async () => {
        throw new Error('GitHub API unreachable')
      },
      now: () => NOW
    })
    await failedCache.backfill({ wait: true })
    expect(
      hasOpenOrUnverifiedReviewHold({
        worktree,
        repo,
        prCache: githubCache.pr,
        now: NOW,
        readPrVerifiedAt: (r, b, n) => failedCache.verifiedAt?.(r, b, n)
      })
    ).toBe(true)

    // 2. Expired closed PR whose refresh succeeds with unchanged closed state (disk fetchedAt unchanged)
    //    is confirmed via verifiedAt and no longer held.
    const verifiedCache = createHostPRCache({
      store: {
        getGitHubCache: () => githubCache,
        setGitHubCache: (next) => {
          githubCache = next
        }
      },
      listWorktrees: async () => ({
        worktrees: [
          {
            id: 'repo-1::/tmp/wt-closed',
            repoId: repo.id,
            branch: 'refs/heads/bot/closed-branch',
            head: 'abc123',
            linkedPR: 88,
            isMainWorktree: false
          }
        ],
        repos: [repo]
      }),
      readPR: async (r, b, linkedPR) => {
        verifiedCache.record(
          r,
          b,
          { kind: 'found', pr: closedPr, fetchedAt: NOW },
          { linkedPRNumber: linkedPR }
        )
      },
      now: () => NOW
    })
    await verifiedCache.backfill({ wait: true })
    expect(githubCache.pr['repo-1::bot/closed-branch']!.fetchedAt).toBe(expiredAt)
    expect(
      hasOpenOrUnverifiedReviewHold({
        worktree,
        repo,
        prCache: githubCache.pr,
        now: NOW,
        readPrVerifiedAt: (r, b, n) => verifiedCache.verifiedAt?.(r, b, n)
      })
    ).toBe(false)

    // 3. Synchronous record-store errors inside checkWorkspace return 'unverified', never throw.
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getSettings: () => ({})
    })
    const throwingHost: BotUsageLimitHoldHost = {
      deps: {
        store: {
          listWorkspaceSessions: () => {
            throw new Error('SQLITE_IOERR: disk I/O error')
          },
          getRecord: () => null,
          isSessionInBackground: () => false,
          isSessionTabVisible: () => false,
          listBackgroundSessionIds: () => [],
          listVisibleSessionIds: () => []
        }
      }
    }
    const throwingChecker = createBotUsageLimitHoldChecker({
      store,
      getHost: () => throwingHost
    })
    expect(
      await throwingChecker.checkWorkspace({ worktreeId: 'repo-1::/tmp/w', path: '/tmp/w', repo })
    ).toBe('unverified')

    // 4. Explicit botWorkspaces: undefined in mergeWorkspaceCleanupRulesInput preserves an opt-out.
    const optedOut = { ...getDefaultWorkspaceCleanupRules(), botWorkspaces: { enabled: false } }
    const merged = mergeWorkspaceCleanupRulesInput(optedOut, {
      ...optedOut,
      botWorkspaces: undefined
    })
    expect(merged.botWorkspaces.enabled).toBe(false)
  })

  it('preserves full ancestor chains beyond 64 path segments and never caches a partial open-chat map after enumeration throws', async () => {
    // 1. Deep (>64 segment) and shallow active file links under distinct worktrees must BOTH hold their worktrees.
    const deepPath = `/wt-deep/common/${'a/'.repeat(65)}file.ts`
    const shallowPath = '/wt-shallow/common/z.ts'
    const ancestorKeys = buildHeldFileAncestorKeySet([deepPath, shallowPath], 'linux')
    expect(ancestorKeys.has('/wt-deep')).toBe(true)
    expect(ancestorKeys.has('/wt-shallow')).toBe(true)

    const dir = mkdtempSync(join(tmpdir(), 'orca-deep-file-hold-'))
    const botItemsStore = BotItemsStore.open(join(dir, 'bot-items.sqlite'))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    const db = (botItemsStore as unknown as { db: Database }).db
    openDbs.push({
      close: () => {
        db.close()
        rmSync(dir, { recursive: true, force: true })
      }
    })
    db.prepare(
      `INSERT INTO items (uid, owner_bot_id, number, chat_id, source, title, description, done_means, status, version, last_event_id, created_at, updated_at, last_activity_at, others_last_event_id)
       VALUES ('item-deep', 'bot-1', 1, 'chat-1', '{"kind":"home","title":"Home Chat"}', 'Deep', '', '', 'working', 1, 1, 1, 1, 1, 0)`
    ).run()
    db.prepare(
      `INSERT INTO active_item_links (item_uid, kind, ref) VALUES ('item-deep', 'file', ?)`
    ).run(deepPath)
    db.prepare(
      `INSERT INTO active_item_links (item_uid, kind, ref) VALUES ('item-deep', 'file', ?)`
    ).run(shallowPath)
    const holds = readActiveBotItemCleanupHolds(db, {
      dispatches: [],
      prs: [],
      automations: [],
      worktreePaths: ['/wt-deep', '/wt-shallow']
    })
    expect(holds.verified).toBe(true)
    expect(holds.heldWorktreePaths).toEqual(['/wt-deep', '/wt-shallow'])

    // 2. Mid-enumeration throw in getOpenChatsByWorkspace must not cache an incomplete map for later workspaces.
    const repo: Repo = {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getSettings: () => ({})
    })
    let failSecondRecord = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    const recordForWt2 = {
      sessionId: 'sess-2',
      location: { executionHostId: LOCAL_EXECUTION_HOST_ID, workspaceId: 'repo-1::/tmp/wt-2' }
    } as unknown as AgentSessionRecord
    const host: BotUsageLimitHoldHost = {
      deps: {
        store: {
          listWorkspaceSessions: () => ({ sessionIds: [], hasUnreadable: false }),
          listVisibleSessionIds: () => ['sess-1', 'sess-2'],
          listBackgroundSessionIds: () => [],
          isSessionTabVisible: () => true,
          isSessionInBackground: () => false,
          getRecord: (id) => {
            if (id === 'sess-2' && failSecondRecord) {
              throw new Error('injected enumeration error')
            }
            return id === 'sess-2' ? recordForWt2 : null
          }
        }
      },
      usageLimitContinue: {
        isSessionCachedOrLoaded: () => true,
        readCleanupUsageLimitWait: async (id) => (id === 'sess-2' ? 'waiting' : 'none')
      }
    }
    const checker = createBotUsageLimitHoldChecker({ store, getHost: () => host })
    // First workspace hits the injected error -> 'unverified'.
    expect(
      await checker.checkWorkspace({ worktreeId: 'repo-1::/tmp/wt-1', path: '/tmp/wt-1', repo })
    ).toBe('unverified')
    // Second workspace while error persists must STILL fail closed ('unverified'), not return 'none'.
    expect(
      await checker.checkWorkspace({ worktreeId: 'repo-1::/tmp/wt-2', path: '/tmp/wt-2', repo })
    ).toBe('unverified')
    // Once enumeration recovers, second workspace discovers sess-2 and returns 'waiting'.
    failSecondRecord = false
    expect(
      await checker.checkWorkspace({ worktreeId: 'repo-1::/tmp/wt-2', path: '/tmp/wt-2', repo })
    ).toBe('waiting')
  })

  it('fails closed on mid-read abort, retries failed automation run loads, detects mid-pass opened chats, and notifies observed unrecorded runs', async () => {
    // 1. Mid-read abort during evaluateCleanupUsageLimitWait must return 'unavailable', never 'none'.
    const abortCtrl = new AbortController()
    const waitResult = await evaluateCleanupUsageLimitWait({
      id: 'sess-abort',
      options: { signal: abortCtrl.signal },
      isCachedOrLoaded: true,
      readCachedOrLoaded: async () => {
        abortCtrl.abort()
        return null
      },
      withSwitchReset: (cut) => cut,
      isCancelled: () => false,
      isScheduledOrEligible: () => false
    })
    expect(waitResult).toBe('unavailable')

    // 2. Failed listAutomationRuns must not poison getRun cache for subsequent calls.
    let failRuns = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    const runStub = { id: 'run-1', status: 'completed' } as unknown as AutomationRun
    const autoIndex = buildBotAutomationIndex(
      partialRuntimeStore({
        listAutomations: () => [],
        listAutomationRuns: () => {
          if (failRuns) {
            throw new Error('transient read error')
          }
          return [runStub]
        }
      })
    )
    expect(() => autoIndex.getRun('run-1')).toThrow('transient read error')
    failRuns = false
    expect(autoIndex.getRun('run-1')).toBe(runStub)

    // 3. A usage-limit chat opened after the first check under a different WSL distro must still hold workspace B
    //    when onRecordsChanged invalidates the cached open-chat index.
    const repo: Repo = {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getSettings: () => ({})
    })
    let openIds: string[] = []
    const recordListeners = new Set<(sessionIds: readonly string[], tabsChanged: boolean) => void>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    const debianRecord = {
      sessionId: 'sess-debian',
      location: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        workspaceId: 'repo-1::/tmp/wt-b',
        wslDistro: 'Debian'
      }
    } as unknown as AgentSessionRecord
    const host: BotUsageLimitHoldHost = {
      deps: {
        store: {
          listWorkspaceSessions: () => ({ sessionIds: [], hasUnreadable: false }),
          listVisibleSessionIds: () => openIds,
          listBackgroundSessionIds: () => [],
          isSessionTabVisible: (id) => openIds.includes(id),
          isSessionInBackground: () => false,
          onRecordsChanged: (listener) => {
            recordListeners.add(listener)
            return () => recordListeners.delete(listener)
          },
          getRecord: (id) => (id === 'sess-debian' ? debianRecord : null)
        }
      },
      usageLimitContinue: {
        isSessionCachedOrLoaded: () => true,
        readCleanupUsageLimitWait: async (id) => (id === 'sess-debian' ? 'waiting' : 'none')
      }
    }
    const checker = createBotUsageLimitHoldChecker({ store, getHost: () => host })
    try {
      expect(
        await checker.checkWorkspace({ worktreeId: 'repo-1::/tmp/wt-a', path: '/tmp/wt-a', repo })
      ).toBe('none')
      openIds = ['sess-debian']
      for (const listener of recordListeners) {
        listener(['sess-debian'], true)
      }
      expect(
        await checker.checkWorkspace({ worktreeId: 'repo-1::/tmp/wt-b', path: '/tmp/wt-b', repo })
      ).toBe('waiting')
    } finally {
      checker.dispose()
    }
    expect(recordListeners.size).toBe(0)

    // 4. An unrecorded scheduled pass still notifies when report() observed running: true, without persisting history,
    //    and a late report() queued right as the run finishes never returns running: true without a notification.
    const historyDir = mkdtempSync(join(tmpdir(), 'orca-unrecorded-notify-'))
    openDbs.push({ close: () => rmSync(historyDir, { recursive: true, force: true }) })
    let releasePs!: () => void
    const psGate = new Promise<void>((resolve) => {
      releasePs = resolve
    })
    const notifySpy = vi.fn()
    const runner = new WorkspaceCleanupRunner({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      runtime: {
        onClientEvent: () => () => {},
        getCrewReadModelHost: () => ({ orchestrationDbChanges: { subscribe: () => () => {} } }),
        getWorktreePs: async () => {
          await psGate
          return { truncated: false, worktrees: [] }
        },
        getExistingOrchestrationDb: () => null,
        listHostPRCacheWorktrees: async () => ({ worktrees: [], repos: [] }),
        notifyWorkspaceCleanupRunFinished: notifySpy
      } as unknown as OrcaRuntimeService,
      store: partialRuntimeStore({
        getRepos: () => [repo],
        getSettings: () => ({ workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() }),
        getGitHubCache: () => ({ pr: {}, issue: {} })
      }),
      historyDirectory: historyDir
    })
    type PrivateRunner = {
      runGate: { track: (p: Promise<unknown>, trigger: 'startup') => Promise<unknown> }
      execute: (trigger: 'startup') => Promise<unknown>
    }
    runner.start()
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes private scheduler entry for an observed startup pass.
      const privateRunner = runner as unknown as PrivateRunner
      const runPromise = privateRunner.runGate.track(privateRunner.execute('startup'), 'startup')
      const duringRun = await runner.report()
      expect(duringRun.running).toBe(true)
      releasePs()
      await runPromise
      expect(notifySpy).toHaveBeenCalledTimes(1)
      expect(await readWorkspaceCleanupRunHistory(historyDir)).toEqual([])

      // Late report() started during an unobserved unrecorded run whose history read finishes after completion
      // must see running: false with 0 notifications, and execute() must clear isRunning() before track()'s finally().
      notifySpy.mockClear()
      let releaseHistoryGate!: () => void
      const historyGate = new Promise<void>((resolve) => {
        releaseHistoryGate = resolve
      })
      const historyHold = withSidecarSnapshotQueue(
        workspaceCleanupRunHistoryFile(historyDir),
        () => historyGate
      )
      let lateReport: ReturnType<WorkspaceCleanupRunner['report']> | undefined
      try {
        const execPromise = privateRunner.execute('startup')
        const runningOnExecuteResolve = execPromise.then(() => runner.isRunning())
        const immediateRun = privateRunner.runGate.track(execPromise, 'startup')
        lateReport = runner.report()
        await immediateRun
        expect(await runningOnExecuteResolve).toBe(false)
        releaseHistoryGate()
        const lateSnapshot = await lateReport
        expect(lateSnapshot.running).toBe(false)
        expect(notifySpy).not.toHaveBeenCalled()
      } finally {
        releaseHistoryGate()
        await historyHold
        await lateReport?.catch(() => undefined)
      }
    } finally {
      runner.stop()
    }
  })

  it('scopes preview repoOverride to one repo, folder siblings, and bot PR backfill without mutating saved policy', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-override-')))
    const g = (cwd: string, ...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e', ...a], { cwd })
    // Why: the scan ids worktrees by Git's checkout spelling (C:/… under Git for Windows), not node:path's.
    const addWorktree = (repoPath: string, branch: string, checkoutPath: string) => {
      g(repoPath, 'worktree', 'add', '-b', branch, checkoutPath, 'main')
      return g(checkoutPath, 'rev-parse', '--show-toplevel').toString().trimEnd()
    }
    const snap = (cwd: string, ref: string) => {
      g(cwd, 'add', '.')
      g(cwd, 'commit', '-m', 'c')
      g(cwd, 'update-ref', `refs/remotes/origin/${ref}`, 'HEAD')
    }
    const defaults = getDefaultWorkspaceCleanupRules()
    const merged = { ...withEveryRuleOff(defaults), merged: { enabled: true } }
    const mk = (id: string, branch: string, p: Repo['workspaceCleanupPolicy']) => {
      const path = join(root, id, 'r')
      execFileSync('git', ['init', '-b', 'main', path])
      writeFileSync(join(path, '.gitignore'), '.env\n')
      snap(path, 'main')
      const wt = addWorktree(path, branch, join(root, id, 'w'))
      const repo: Repo = { id, path, displayName: id, badgeColor: '', addedAt: 0 }
      repo.workspaceCleanupPolicy = p
      return { repo, wt, summary: makeSummary(composeWorktreeId(id, wt), id, wt, branch) }
    }
    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(NOW)
    try {
      const a = mk('a', 'feat-a', { mode: 'off' })
      const b = mk('b', 'feat-b', { mode: 'custom', rules: merged })
      writeFileSync(join(a.wt, '.env'), 'S=1\n')
      const botBr = 'bot/closed-pr'
      const botWt = addWorktree(a.repo.path, botBr, join(root, 'a', 'bot'))
      writeFileSync(join(botWt, 'f'), 'bot\n')
      snap(botWt, botBr)
      const botWtId = composeWorktreeId(a.repo.id, botWt)
      const db = new OrchestrationDb(':memory:')
      openDbs.push(db)
      db.db.exec(
        "INSERT INTO runs(id,objective) VALUES('r1','b'); INSERT INTO dispatch_contexts(id,run_id,task_id,assignee_handle,status,origin_ref) VALUES('d1','r1','t1','w:1','completed','bot-item:1');"
      )
      const q1 =
        "INSERT INTO worker_dispatches(dispatch_id,state,worktree_id,agent_terminal_handle,effects) VALUES('d1','succeeded',?,'w:1',?)"
      const q2 =
        "INSERT INTO worker_terminal_resources(id,origin_dispatch_id,owner_dispatch_id,worktree_id,terminal_handle,ownership_state,release_state,created_at) VALUES('res1','d1','d1',?,'w:1','released','released',?)"
      const fx = JSON.stringify([{ kind: 'worktree', id: botWtId, action: 'created_child' }])
      const ts = new Date(OLD_ACTIVITY - 30_000).toISOString().replace('T', ' ').slice(0, 19)
      db.db.prepare(q1).run(botWtId, fx)
      db.db.prepare(q2).run(botWtId, ts)
      const repos = [a.repo, b.repo]
      let worktrees = [a.summary, b.summary]
      let globalPolicy: typeof defaults = { ...merged, keepWhen: 'uncommitted' }
      const pr = (number: number, state: PRInfo['state'], fetchedAt = NOW) => ({
        data: makePR({ number, state, url: `https://github.com/org/repo-1/pull/${number}` }),
        fetchedAt
      })
      const prCache = {
        [`${a.repo.path}::feat-a`]: pr(1, 'merged'),
        [`${b.repo.path}::feat-b`]: pr(2, 'merged'),
        [`a::${botBr}`]: pr(77, 'closed', NOW - 3_600_000)
      }
      let verifiedBot = false
      const runner = new WorkspaceCleanupRunner({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preview stub.
        runtime: {
          getWorktreePs: () => Promise.resolve({ worktrees, truncated: false }),
          getLocalProvider: () => ({ listProcesses: () => Promise.resolve([]) }),
          listTerminals: () => Promise.resolve({ terminals: [], truncated: false }),
          getExistingOrchestrationDb: () => db,
          listOrchestrationWorkerServers: () => Promise.resolve([]),
          hostPRCache: {
            record: () => {},
            backfill: (o?: { worktreeIds?: readonly string[] }) => {
              verifiedBot ||= Boolean(o?.worktreeIds?.includes(botWtId))
              return Promise.resolve()
            },
            verifiedAt: (_r: unknown, br: string, n: number) =>
              verifiedBot && br === `refs/heads/${botBr}` && n === 77 ? NOW : undefined
          }
        } as unknown as OrcaRuntimeService,
        store: partialRuntimeStore({
          getProjects: () => [],
          getSettings: () => ({ workspaceCleanupPolicy: globalPolicy }),
          getRepos: () => repos,
          getRepo: (id) => repos.find((r) => r.id === id),
          getGitHubCache: () => ({ pr: prCache, issue: {} })
        }),
        historyDirectory: root
      })
      const run = (policy: unknown) => runner.preview(undefined, { repoId: 'a', policy })
      const evals = (p: Awaited<ReturnType<typeof run>>) =>
        p.rows.map((r) => [r.repoId, r.evaluation])
      const previews = await Promise.all([
        run({ mode: 'custom', rules: { ...merged, keepWhen: 'any-local-files' } }),
        run({ mode: 'custom', rules: { ...merged, keepWhen: 'uncommitted' } }),
        run({ mode: 'off' }),
        run(null)
      ])
      expect(previews.map(evals)).toEqual([
        [['a', { action: 'keep', cause: 'ignored-files', reason: 'merged' }]],
        [['a', { action: 'delete', reason: 'merged' }]],
        [['a', { action: 'keep', cause: 'project-off' }]],
        [['a', { action: 'delete', reason: 'merged' }]]
      ])
      expect(a.repo.workspaceCleanupPolicy).toEqual({ mode: 'off' })
      const lineage = { parentWorkspaceKey: 'folder:f1' as const }
      worktrees = worktrees.map((s) => ({ ...s, workspaceLineage: lineage }))
      const [fOff, fGlobal] = await Promise.all([run({ mode: 'off' }), run(null)])
      expect(fOff.rows.map((r) => r.evaluation.action)).toEqual(['keep', 'keep'])
      expect(fGlobal.rows.map((r) => [r.repoId, r.folderKey, r.evaluation])).toEqual([
        ['a', 'folder:f1', { action: 'delete', reason: 'merged' }],
        ['b', 'folder:f1', { action: 'delete', reason: 'merged' }]
      ])
      globalPolicy = defaults
      const botSum = makeSummary(botWtId, 'a', botWt, `refs/heads/${botBr}`)
      worktrees = [{ ...botSum, createdAt: OLD_ACTIVITY - 60_000 }, b.summary]
      expect(evals(await run(null))).toEqual([['a', { action: 'delete', reason: 'bot-workspace' }]])
    } finally {
      dateSpy.mockRestore()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
