import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  evaluateWorkspaceCleanup,
  WORKSPACE_CLEANUP_RULE_GRACE_MS
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { BotItemsStore } from '../../bots/bot-items-store'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  buildHeldFileWorktreeIds,
  collectWorktreePrItemRefs,
  hasOpenOrUnverifiedReviewHold,
  normalizePathForContainment
} from './workspace-cleanup-bot-holds'
import { readBotItemsCleanupHolds } from './workspace-cleanup-bot-item-holds'
import {
  readCleanupUsageLimitWaitForController,
  resolvePublishedUsageLimitState
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import { readBotOrchestrationSnapshot } from './workspace-cleanup-bot-orchestration'
import {
  createBotUsageLimitHoldChecker,
  resolveCandidateChatWslDistros,
  type BotUsageLimitHoldHost
} from './workspace-cleanup-bot-usage-limit'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'
import { decideWorkspaceCleanups } from './workspace-cleanup-removal-step'

const NOW = 1_800_000_000_000
const OLD_ACTIVITY = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const tempDirs: string[] = []
const openDbs: { dispose?: () => void; close?: () => void }[] = []

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function testGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com'
  }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_INDEX_FILE
  delete env.GIT_COMMON_DIR
  delete env.GIT_OBJECT_DIRECTORY
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES
  return env
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: testGitEnv()
  }).trim()
}

function createFeatureWorktree(branch: string): {
  repo: Repo
  worktreePath: string
  worktreeId: string
  headOid: string
} {
  const root = makeTempDir('orca-bot-safety-')
  const repoPath = join(root, 'repo')
  const worktreePath = join(root, 'wt-bot')
  execFileSync('git', ['init', '-b', 'main', repoPath], { encoding: 'utf8', env: testGitEnv() })
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  git(repoPath, ['add', 'README.md'])
  git(repoPath, ['commit', '-m', 'init'])
  git(repoPath, ['worktree', 'add', '-b', branch, worktreePath, 'main'])
  writeFileSync(join(worktreePath, 'feature.txt'), 'bot work\n')
  git(worktreePath, ['add', 'feature.txt'])
  git(worktreePath, ['commit', '-m', 'bot change'])
  const headOid = git(worktreePath, ['rev-parse', 'HEAD'])
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 0
  }
  return { repo, worktreePath, worktreeId: `${repo.id}::${worktreePath}`, headOid }
}

function makePR(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 42,
    title: 'Bot PR',
    state: 'merged',
    url: 'https://github.com/org/repo-1/pull/42',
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
  branch: string,
  workspaceLineage?: RuntimeWorktreePsSummary['workspaceLineage']
): RuntimeWorktreePsSummary {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
  return {
    workspaceKind: 'git',
    worktreeId,
    repoId,
    path,
    displayName: 'bot-wt',
    branch,
    isMainWorktree: false,
    isPinned: false,
    isActive: false,
    isArchived: false,
    createdAt: OLD_ACTIVITY - 60_000,
    lastActivityAt: OLD_ACTIVITY,
    unverifiableTerminalCount: 0,
    agents: [],
    ...(workspaceLineage ? { workspaceLineage } : {})
  } as unknown as RuntimeWorktreePsSummary
}

afterEach(() => {
  while (openDbs.length > 0) {
    const db = openDbs.pop()!
    db.dispose?.()
    db.close?.()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('bot worktree auto-cleanup mandatory safety invariants', () => {
  it('Safety #1: derives WSL distro from project runtime settings for Windows checkouts and holds cold WSL usage-limit waits', async () => {
    const repo: Repo = {
      id: 'repo-win',
      path: 'C:\\Users\\dev\\app',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    const project = {
      id: 'proj-win',
      displayName: 'app',
      sourceRepoIds: ['repo-win'],
      localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' },
      createdAt: 0,
      updatedAt: 0
    } as unknown as Project
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getProjects: () => [project],
      getSettings: () => ({})
    })
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      const distros = resolveCandidateChatWslDistros(store, repo, 'C:\\Users\\dev\\wt-bot')
      expect(distros).toContain('Ubuntu')
      expect(distros).toContain(null)

      const queriedDistros: (string | null)[] = []
      const readWait = vi.fn(async () => 'waiting' as const)
      const host: BotUsageLimitHoldHost = {
        deps: {
          store: {
            getRecord: (id) =>
              id === 'sess-wsl'
                ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
                  ({
                    sessionId: 'sess-wsl',
                    location: {
                      executionHostId: 'local',
                      workspaceKind: 'git-worktree',
                      workspaceId: 'repo-win::C:\\Users\\dev\\wt-bot',
                      wslDistro: 'Ubuntu'
                    }
                  } as never)
                : null,
            listVisibleSessionIds: () => [],
            listBackgroundSessionIds: () => [],
            isSessionTabVisible: (id) => id === 'sess-wsl',
            isSessionInBackground: () => false,
            listWorkspaceSessions: (location) => {
              queriedDistros.push(location.wslDistro)
              return location.wslDistro === 'Ubuntu'
                ? { sessionIds: ['sess-wsl'], hasUnreadable: false }
                : { sessionIds: [], hasUnreadable: false }
            }
          }
        },
        usageLimitContinue: {
          isSessionCachedOrLoaded: () => false,
          readCleanupUsageLimitWait: readWait
        }
      }
      const checker = createBotUsageLimitHoldChecker({ store, getHost: () => host })
      const outcome = await checker.checkWorkspace({
        worktreeId: 'repo-win::C:\\Users\\dev\\wt-bot',
        path: 'C:\\Users\\dev\\wt-bot',
        repo
      })
      expect(queriedDistros).toContain('Ubuntu')
      expect(readWait).toHaveBeenCalledWith('sess-wsl', { signal: undefined })
      expect(outcome).toBe('waiting')
    } finally {
      if (originalPlatform) {
        Object.defineProperty(process, 'platform', originalPlatform)
      }
    }
  })

  it('Safety #2: never bypasses fail-closed protections for shared-folder members on SQLITE_CORRUPT', async () => {
    const { repo, worktreePath, worktreeId, headOid } =
      createFeatureWorktree('bot/shared-folder-wt')
    const prCache = {
      'repo-1::bot/shared-folder-wt': { data: makePR({ headSha: headOid }), fetchedAt: NOW }
    }
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      getBots: () => [{ id: 'bot-1', folderWorkspaceId: 'fw-bot-1' } as Bot],
      getGitHubCache: () => ({ pr: prCache, issue: {} }),
      getAllWorkspaceLineage: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
        ({
          [worktreeWorkspaceKey(worktreeId)]: {
            childWorkspaceKey: worktreeWorkspaceKey(worktreeId),
            parentWorkspaceKey: folderWorkspaceKey('shared-folder-1'),
            capture: { source: 'manual-action', confidence: 'explicit' },
            origin: 'user',
            createdAt: 0
          }
        }) as unknown as ReturnType<NonNullable<RuntimeStore['getAllWorkspaceLineage']>>
    })
    const summary = makeSummary(
      worktreeId,
      repo.id,
      worktreePath,
      'refs/heads/bot/shared-folder-wt',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      {
        parentWorkspaceKey: folderWorkspaceKey('shared-folder-1')
      } as RuntimeWorktreePsSummary['workspaceLineage']
    )
    const workspaces = await collectWorkspaceCleanupWorkspaces({
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      runtime: {
        getWorktreePs: async () => ({ truncated: false, worktrees: [summary] }),
        getExistingOrchestrationDb: () => {
          throw new Error('SQLITE_CORRUPT: database disk image is malformed')
        }
      } as unknown as OrcaRuntimeService,
      globalRules: { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } },
      now: NOW,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    expect(workspaces[0]!.localFolderKey).toBe('folder:shared-folder-1')
    expect(workspaces[0]!.input.blockers).toContain('bot-storage-unverified')
    expect(
      evaluateWorkspaceCleanup(
        { ...workspaces[0]!.input, lastActivityAt: OLD_ACTIVITY },
        workspaces[0]!.policy,
        NOW
      )
    ).toEqual({ action: 'keep', cause: 'bot-storage-unverified', reason: 'merged' })
  })

  it('Safety #3: holds same-number cross-repo review attachments identified by repoId or taskSourceContext even without URL', () => {
    const repo: Repo = {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'repo-1',
      badgeColor: '#000',
      addedAt: 0
    }
    const prCache = { 'repo-1::bot/pr-42': { data: makePR() } }

    expect(
      hasOpenOrUnverifiedReviewHold({
        repo,
        prCache,
        worktree: {
          branch: 'refs/heads/bot/pr-42',
          linkedPR: 42,
          linkedItems: [{ provider: 'github', type: 'pr', number: 42, repoId: 'repo-1' }]
        }
      })
    ).toBe(false)

    expect(
      hasOpenOrUnverifiedReviewHold({
        repo,
        prCache,
        worktree: {
          branch: 'refs/heads/bot/pr-42',
          linkedPR: 42,
          linkedItems: [{ provider: 'github', type: 'pr', number: 42, repoId: 'repo-other' }]
        }
      })
    ).toBe(true)

    expect(
      hasOpenOrUnverifiedReviewHold({
        repo,
        prCache,
        worktree: {
          branch: 'refs/heads/bot/pr-42',
          linkedPR: 42,
          linkedItems: [
            {
              provider: 'github',
              type: 'pr',
              number: 42,
              taskSourceContext: {
                kind: 'task-source',
                provider: 'github',
                projectId: 'proj-other',
                hostId: 'local',
                providerIdentity: {
                  provider: 'github',
                  host: 'github.com',
                  owner: 'other-org',
                  repo: 'other-repo'
                }
              }
            }
          ]
        }
      })
    ).toBe(true)

    expect(
      hasOpenOrUnverifiedReviewHold({
        repo,
        prCache,
        worktree: {
          branch: 'refs/heads/bot/pr-42',
          linkedPR: 42,
          linkedItems: [
            {
              provider: 'github',
              type: 'pr',
              number: 42,
              taskSourceContext: {
                kind: 'task-source',
                provider: 'github',
                projectId: 'proj-other',
                hostId: 'local',
                repoId: 'repo-other'
              }
            }
          ]
        }
      })
    ).toBe(true)

    expect(
      hasOpenOrUnverifiedReviewHold({
        repo,
        prCache,
        worktree: {
          branch: 'refs/heads/bot/pr-42',
          linkedPR: 42,
          linkedItems: [{ provider: 'gitlab', type: 'mr', number: 42 }]
        }
      })
    ).toBe(true)
  })

  it('Safety #4: unfinished bot automations block general merged cleanup even with no live agent row', async () => {
    const { repo, worktreePath, worktreeId, headOid } = createFeatureWorktree('bot/auto-active')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    const automation = {
      id: 'auto-bot-1',
      name: 'Bot daily',
      prompt: 'check',
      precheck: null,
      agentId: 'codex',
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'none' },
      projectId: repo.id,
      executionTargetType: 'local',
      executionTargetId: 'local',
      schedulerOwner: 'client',
      workspaceMode: 'new_per_run',
      workspaceId: null,
      baseBranch: null,
      reuseSession: false,
      timezone: 'UTC',
      rrule: 'FREQ=DAILY',
      enabled: true,
      createdAt: 0,
      updatedAt: 0
    } as unknown as Automation
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    const activeRun = {
      id: 'run-auto-1',
      automationId: automation.id,
      trigger: 'scheduled',
      status: 'dispatched',
      workspaceId: null,
      terminalPtyId: null,
      startedAt: OLD_ACTIVITY - 120_000
    } as unknown as AutomationRun
    const meta: WorktreeMeta = {
      displayName: 'bot-auto',
      comment: '',
      linkedIssue: null,
      linkedPR: 42,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: OLD_ACTIVITY,
      automationProvenance: {
        kind: 'created-by-automation',
        automationId: automation.id,
        automationRunId: activeRun.id,
        automationNameSnapshot: automation.name,
        automationRunTitleSnapshot: 'Bot daily run',
        executionTargetType: 'local',
        executionTargetId: 'local',
        projectId: repo.id,
        repoId: repo.id,
        createdAt: OLD_ACTIVITY - 60_000
      }
    }
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getWorktreeMeta: (id) => (id === worktreeId ? meta : undefined),
      listAutomations: () => [automation],
      listAutomationRuns: () => [activeRun],
      getGitHubCache: () => ({
        pr: { 'repo-1::bot/auto-active': { data: makePR({ headSha: headOid }), fetchedAt: NOW } },
        issue: {}
      })
    })
    const workspaces = await collectWorkspaceCleanupWorkspaces({
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      runtime: {
        getWorktreePs: async () => ({
          truncated: false,
          worktrees: [makeSummary(worktreeId, repo.id, worktreePath, 'refs/heads/bot/auto-active')]
        }),
        getExistingOrchestrationDb: () => null
      } as unknown as OrcaRuntimeService,
      globalRules: { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } },
      now: NOW,
      readPairedFolderChildren: async () => ({ complete: true, children: [] })
    })
    expect(workspaces[0]!.input.blockers).toContain('bot-work-active')
    expect(
      evaluateWorkspaceCleanup(
        { ...workspaces[0]!.input, lastActivityAt: OLD_ACTIVITY },
        workspaces[0]!.policy,
        NOW
      )
    ).toEqual({ action: 'keep', cause: 'bot-work-active', reason: 'merged' })
  })

  it('holds on open bot items, closed items with owed mail, active file links, retained workers, and unverified cold checks', async () => {
    const itemsStore = BotItemsStore.open(':memory:')
    openDbs.push({ dispose: () => itemsStore.dispose() })
    const item = itemsStore.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home' },
        title: 'Work item',
        status: 'working',
        links: [
          { kind: 'dispatch', ref: 'disp-1' },
          { kind: 'pr', ref: 'stablyai/orca#48061' },
          { kind: 'file', ref: 'C:\\Users\\Bot\\WT\\notes.md' },
          { kind: 'file', ref: '\\\\wsl$\\Ubuntu\\home\\dev\\wt\\report.md' },
          { kind: 'file', ref: '/Users/Dev/WT/sub/../artifact.txt' }
        ]
      },
      { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
    )
    const collectedPrRefs = collectWorktreePrItemRefs(
      { branch: 'refs/heads/bot/pr-link', linkedPR: 48061 },
      { id: 'repo-1', path: '/tmp/repo-1' },
      {
        'repo-1::bot/pr-link': {
          data: makePR({
            number: 48061,
            state: 'merged',
            url: 'https://github.com/stablyai/orca/pull/48061'
          })
        }
      }
    )
    expect(collectedPrRefs).toContain('stablyai/orca#48061')

    const whileOpen = await readBotItemsCleanupHolds({
      existingStore: async () => ({
        activeCleanupHolds: async (query) => itemsStore.activeCleanupHolds(query)
      }),
      dispatches: ['disp-1'],
      prs: collectedPrRefs,
      automations: [],
      includeFiles: true
    })
    expect(whileOpen.status).toBe('ok')
    if (whileOpen.status === 'ok') {
      expect(whileOpen.dispatches.has('disp-1')).toBe(true)
      expect(whileOpen.prsLower.has('stablyai/orca#48061')).toBe(true)
      const heldFiles = buildHeldFileWorktreeIds(
        [
          { worktreeId: 'wt-win', path: 'c:/users/bot/wt' },
          { worktreeId: 'wt-wsl', path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt' },
          { worktreeId: 'wt-mac', path: '/Users/Dev/WT' }
        ],
        whileOpen.filePaths
      )
      expect(heldFiles.has('wt-win')).toBe(true)
      expect(heldFiles.has('wt-wsl')).toBe(true)
      expect(heldFiles.has('wt-mac')).toBe(true)
      expect(normalizePathForContainment('/Users/Dev/WT', 'darwin')).toBe(
        normalizePathForContainment('/users/dev/wt/sub/..', 'darwin')
      )
    }

    itemsStore.ownerStatus({ uids: [item.uid], to: 'done' }, { kind: 'owner' })
    expect(
      itemsStore.activeCleanupHolds({
        dispatches: ['disp-1'],
        prs: [],
        automations: [],
        includeFiles: true
      }).dispatches
    ).toEqual(['disp-1'])
    for (const mail of itemsStore.owedMail(0).mails) {
      itemsStore.markMailSent(mail.changes.map((change) => change.event.id))
    }
    expect(
      itemsStore.activeCleanupHolds({
        dispatches: ['disp-1'],
        prs: [],
        automations: [],
        includeFiles: true
      })
    ).toMatchObject({ dispatches: [], files: [], verified: true })

    const orchDb = new OrchestrationDb(':memory:')
    openDbs.push({ close: () => orchDb.close() })
    orchDb.db.prepare(`INSERT INTO runs (id, objective) VALUES ('run-1', 'bot')`).run()
    orchDb.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_handle, status)
         VALUES ('disp-ret', 'run-1', 'task-ret', 'worker:ret', 'completed')`
      )
      .run()
    orchDb.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle, effects)
         VALUES ('disp-ret', 'succeeded', 'repo-1::/tmp/wt-ret', 'worker:ret', '[]')`
      )
      .run()
    orchDb.db
      .prepare(
        `INSERT INTO worker_terminal_resources (
           id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle,
           ownership_state, release_state
         ) VALUES ('res-ret', 'disp-ret', 'disp-ret', NULL, 'worker:ret', 'owned', 'retained')`
      )
      .run()
    const snap = readBotOrchestrationSnapshot({
      getOrchestrationDb: () => orchDb,
      worktreeIds: ['repo-1::/tmp/wt-ret'],
      bots: []
    })
    expect(snap.status).toBe('ok')
    if (snap.status === 'ok') {
      expect(snap.byWorktreeId.get('repo-1::/tmp/wt-ret')?.hasActiveOrRetainedWorker).toBe(true)
    }

    const repo: Repo = {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const evaluations = await decideWorkspaceCleanups(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      {
        listTerminals: async () => ({ truncated: false, terminals: [] }),
        getLocalProvider: () => ({ listProcesses: async () => [] })
      } as unknown as OrcaRuntimeService,
      [
        {
          ref: {
            worktreeId: 'repo-1::/tmp/wt-1',
            repoId: repo.id,
            repoName: repo.displayName,
            displayName: 'wt-1',
            branch: 'bot/1',
            path: '/tmp/wt-1'
          },
          repo,
          policy: {
            source: 'global',
            rules: getDefaultWorkspaceCleanupRules(),
            inactiveActionSupported: false
          },
          input: {
            reasons: ['bot-workspace'],
            blockers: [],
            lastActivityAt: OLD_ACTIVITY,
            git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW }
          },
          paneAgentStates: new Map(),
          removing: false,
          identity: 'local|repo-1::/tmp/wt-1',
          folderSiblings: [],
          localFolderKey: null,
          findPairedHeldFolders: async () => new Set(),
          readPairedFolderChildren: async () => ({ complete: true, children: [] })
        }
      ],
      NOW,
      {
        usageLimitChecker: {
          checkWorkspace: async () => 'unverified',
          coldReadsUsed: () => 0,
          dispose: () => {}
        }
      }
    )
    expect(evaluations).toEqual([
      { action: 'keep', cause: 'bot-storage-unverified', reason: 'bot-workspace' }
    ])
  })

  it('fails closed when chat host is null with refusal or persisted DB, and skips exhausted/cancelled usage-limit cuts', async () => {
    const repo: Repo = {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
    const store = partialRuntimeStore({ getRepos: () => [repo], getSettings: () => ({}) })
    const refusedChecker = createBotUsageLimitHoldChecker({
      store,
      getHost: () => null,
      getHostRefusal: () => new Error('journal refused'),
      hasPersistedChats: async () => false
    })
    expect(
      await refusedChecker.checkWorkspace({ worktreeId: 'repo-1::/tmp/w', path: '/tmp/w', repo })
    ).toBe('unverified')

    const unbootedDbChecker = createBotUsageLimitHoldChecker({
      store,
      getHost: () => null,
      getHostRefusal: () => null,
      hasPersistedChats: async () => true
    })
    expect(
      await unbootedDbChecker.checkWorkspace({ worktreeId: 'repo-1::/tmp/w', path: '/tmp/w', repo })
    ).toBe('unverified')

    const cleanNoDbChecker = createBotUsageLimitHoldChecker({
      store,
      getHost: () => null,
      getHostRefusal: () => null,
      hasPersistedChats: async () => false
    })
    expect(
      await cleanNoDbChecker.checkWorkspace({ worktreeId: 'repo-1::/tmp/w', path: '/tmp/w', repo })
    ).toBe('none')

    // A chat host that starts, or is refused, while the database is read must hold the workspace.
    const startedHost: BotUsageLimitHoldHost = {
      deps: {
        store: {
          getRecord: () => null,
          listVisibleSessionIds: () => [],
          listBackgroundSessionIds: () => [],
          isSessionTabVisible: () => true,
          isSessionInBackground: () => false,
          listWorkspaceSessions: () => ({ sessionIds: ['waiting-chat'], hasUnreadable: false })
        }
      },
      usageLimitContinue: { readCleanupUsageLimitWait: async () => 'waiting' }
    }
    for (const startup of [
      { host: startedHost, refusal: null },
      { host: null, refusal: new Error('journal refused') }
    ]) {
      let probed = false
      const racedChecker = createBotUsageLimitHoldChecker({
        store,
        getHost: () => (probed ? startup.host : null),
        getHostRefusal: () => (probed ? startup.refusal : null),
        hasPersistedChats: async () => {
          probed = true
          return false
        }
      })
      expect(
        await racedChecker.checkWorkspace({ worktreeId: 'repo-1::/tmp/w', path: '/tmp/w', repo })
      ).toBe('unverified')
    }

    // Cancelled cut must short-circuit isEligible() completely (0 calls).
    const isEligibleSpy = vi.fn(() => true)
    const cancelledPublished = resolvePublishedUsageLimitState({
      cut: { turnItemId: 't-1', chain: 0, resetsAt: NOW + 60_000 },
      hold: {
        resetsAt: NOW + 60_000,
        unknownReset: false,
        awaitingRoom: false,
        awaitingReading: false,
        releasedByRoom: false
      },
      cancel: { turnItemId: 't-1', resetsAt: NOW + 60_000 },
      attempt: undefined,
      isEligible: isEligibleSpy
    })
    expect(cancelledPublished?.state).toBe('cancelled')
    expect(isEligibleSpy).not.toHaveBeenCalled()

    // Exhausted 5 attempts (state === 'failed') must return 'none', not 'waiting'.
    const exhaustedCut = { turnItemId: 't-2', chain: 0, resetsAt: NOW + 60_000 }
    const attempts = new Map([['sess-1', { identity: 't-2:0', count: 5 }]])
    const exhaustedOutcome = await readCleanupUsageLimitWaitForController(
      'sess-1',
      undefined,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      {
        sessions: new Map([['sess-1', {}]]),
        host: { store: { getRecord: () => null } }
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      { has: () => true, read: async () => exhaustedCut } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      { withSwitchReset: (_id: string, cut: typeof exhaustedCut) => cut } as never,
      attempts,
      () => ({ turnItemId: 't-2', resetsAt: NOW + 60_000, state: 'failed' }),
      () => true
    )
    expect(exhaustedOutcome).toBe('none')
  })
})
