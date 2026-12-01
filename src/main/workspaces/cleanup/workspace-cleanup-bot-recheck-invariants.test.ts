import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type Database from '../../sqlite/sync-database'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  getDefaultWorkspaceCleanupRules,
  mergeWorkspaceCleanupRulesInput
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

const NOW = 1_800_000_000_000
const OLD_ACTIVITY = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const openDbs: { close?: () => void }[] = []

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
    const store = partialRuntimeStore({ getRepos: () => [repo], getSettings: () => ({}) })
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
    // 1. Deep (>64 segment) active file link followed by a shallow sibling must still hold /wt.
    const deepPath = `/wt/common/${'a/'.repeat(62)}file.ts`
    const shallowPath = '/wt/common/z.ts'
    const ancestorKeys = buildHeldFileAncestorKeySet([deepPath, shallowPath], 'linux')
    expect(ancestorKeys.has('/wt')).toBe(true)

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
      worktreePaths: ['/wt']
    })
    expect(holds.verified).toBe(true)
    expect(holds.heldWorktreePaths).toEqual(['/wt'])

    // 2. Mid-enumeration throw in getOpenChatsByWorkspace must not cache an incomplete map for later workspaces.
    const repo: Repo = {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const store = partialRuntimeStore({ getRepos: () => [repo], getSettings: () => ({}) })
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
})
