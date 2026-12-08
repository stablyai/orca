import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  evaluateWorkspaceCleanup,
  WORKSPACE_CLEANUP_RULE_GRACE_MS
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readWorkspaceCleanupRunHistory } from './workspace-cleanup-run-history'
import { summarizeWorkspaceCleanupRun } from './workspace-cleanup-run-summary'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

const NOW = Date.now()
const OLD = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

function createBotRepo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-bot-visibility-')))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const repoPath = join(root, 'repo')
  const wtPath = join(root, 'wt-bot')
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))
  )
  const cfg = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  execFileSync('git', ['init', '-b', 'main', repoPath], { env })
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  execFileSync('git', [...cfg, 'add', '.'], { cwd: repoPath, env })
  execFileSync('git', [...cfg, 'commit', '-m', 'init'], { cwd: repoPath, env })
  execFileSync('git', ['worktree', 'add', '-b', 'bot/task', wtPath, 'main'], { cwd: repoPath, env })
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 0
  }
  return { root, repo, wtPath, wtId: `${repo.id}::${wtPath}` }
}

function seedActiveWorker(db: OrchestrationDb, worktreeId: string): void {
  const createdAt = new Date(OLD - 30_000).toISOString().replace('T', ' ').slice(0, 19)
  db.db.prepare(`INSERT OR IGNORE INTO runs (id, objective) VALUES ('run-1', 'bot')`).run()
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_handle, status, origin_ref)
       VALUES ('d1', 'run-1', 't1', 'worker:d1', 'dispatched', 'bot-item:item-1')`
    )
    .run()
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle, effects)
       VALUES ('d1', 'ready', ?, 'worker:d1', ?)`
    )
    .run(
      worktreeId,
      JSON.stringify([{ kind: 'worktree', id: worktreeId, action: 'created_child' }])
    )
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources (
         id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle,
         ownership_state, release_state, created_at
       ) VALUES ('r1', 'd1', 'd1', ?, 'worker:d1', 'owned', 'retained', ?)`
    )
    .run(worktreeId, createdAt)
}

describe('bot cleanup kept-reason receipts and visibility', () => {
  it('surfaces bot hold keep causes even before qualification and ranks them ahead of unrelated pinned rows', () => {
    const policy = {
      source: 'global' as const,
      rules: getDefaultWorkspaceCleanupRules(),
      inactiveActionSupported: true
    }
    const base = {
      reasons: [],
      lastActivityAt: OLD,
      git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW }
    }
    for (const hold of [
      'bot-work-active',
      'bot-workspace-shared',
      'bot-storage-unverified'
    ] as const) {
      expect(evaluateWorkspaceCleanup({ ...base, blockers: [hold] }, policy, NOW)).toEqual({
        action: 'keep',
        cause: hold
      })
    }
    const ref = (worktreeId: string, displayName: string) => ({
      worktreeId,
      repoId: 'repo-1',
      repoName: 'app',
      displayName,
      branch: displayName,
      path: `/${displayName}`
    })
    const summary = summarizeWorkspaceCleanupRun({
      id: 'r1',
      trigger: 'hourly',
      startedAt: NOW,
      finishedAt: NOW + 100,
      rows: [
        { ...ref('repo-1::/pinned', 'pinned'), outcome: 'kept', keepCause: 'pinned' },
        {
          ...ref('repo-1::/bot', 'bot'),
          outcome: 'kept',
          keepCause: 'archive-script',
          reason: 'bot-workspace'
        }
      ]
    })
    expect(summary.rows.map((row) => row.worktreeId)).toEqual(['repo-1::/bot', 'repo-1::/pinned'])
  })

  it('records notable bot kept receipts once (bot-work-active & archive-script), deduplicates unchanged hourly repeats, and records state changes', async () => {
    const nowSpy = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.now() + 2 * WORKSPACE_CLEANUP_RULE_GRACE_MS)
    cleanups.push(() => nowSpy.mockRestore())
    const { root, repo, wtPath, wtId } = createBotRepo()
    writeFileSync(join(repo.path, 'orca.yaml'), 'scripts:\n  archive: echo teardown\n')

    const db = new OrchestrationDb(':memory:')
    cleanups.push(() => db.close())
    seedActiveWorker(db, wtId)

    const notifySpy = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture provides the subset of RuntimeWorktreePsSummary fields read by cleanup.
    const summary = {
      workspaceKind: 'git',
      worktreeId: wtId,
      repoId: repo.id,
      path: wtPath,
      displayName: 'bot-wt',
      branch: 'refs/heads/bot/task',
      isMainWorktree: false,
      isPinned: false,
      isActive: false,
      isArchived: false,
      createdAt: OLD - 60_000,
      lastActivityAt: OLD,
      unverifiableTerminalCount: 0,
      agents: []
    } as unknown as RuntimeWorktreePsSummary
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies only the runtime methods invoked by WorkspaceCleanupRunner.
    const runtime = {
      onClientEvent: () => () => {},
      getWorktreePs: async () => ({ truncated: false, worktrees: [summary] }),
      getExistingOrchestrationDb: () => db,
      listConnectedClientSessions: () => [],
      listTerminals: async () => ({ terminals: [], truncated: false }),
      getLocalProvider: () => ({ listProcesses: async () => [] }),
      notifyWorkspaceCleanupRunFinished: notifySpy
    } as unknown as OrcaRuntimeService
    const runner = new WorkspaceCleanupRunner({
      runtime,
      store: partialRuntimeStore({
        getRepos: () => [repo],
        getSettings: () => ({ workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() }),
        getGitHubCache: () => ({ pr: {}, issue: {} })
      }),
      historyDirectory: root
    })
    runner.start()
    cleanups.push(() => runner.stop())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test drives private scheduled execute() entry directly.
    const scheduled = runner as unknown as {
      execute: (trigger: 'startup' | 'hourly') => Promise<unknown>
    }

    await scheduled.execute('startup')
    expect((await readWorkspaceCleanupRunHistory(root))[0]?.rows[0]).toMatchObject({
      outcome: 'kept',
      keepCause: 'bot-work-active'
    })
    await scheduled.execute('hourly')
    expect(await readWorkspaceCleanupRunHistory(root)).toHaveLength(1)
    expect(notifySpy).toHaveBeenCalledTimes(1)

    db.db.exec(`
      UPDATE dispatch_contexts SET status = 'completed' WHERE id = 'd1';
      UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = 'd1';
      UPDATE worker_terminal_resources SET ownership_state = 'released', release_state = 'released' WHERE id = 'r1';
    `)
    await scheduled.execute('hourly')
    const afterSettle = await readWorkspaceCleanupRunHistory(root)
    expect(afterSettle).toHaveLength(2)
    expect(afterSettle[0]?.rows[0]).toMatchObject({
      outcome: 'kept',
      keepCause: 'archive-script',
      reason: 'bot-workspace'
    })
    await scheduled.execute('hourly')
    expect(await readWorkspaceCleanupRunHistory(root)).toHaveLength(2)
    await runner.runNow('run-now')
    expect(await readWorkspaceCleanupRunHistory(root)).toHaveLength(3)
  })
})
