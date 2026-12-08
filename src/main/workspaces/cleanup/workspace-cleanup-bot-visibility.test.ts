import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  WORKSPACE_CLEANUP_BULK_SELECT_EXCLUSIONS,
  canQueueWorkspaceCleanupCandidate
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import {
  evaluateWorkspaceCleanup,
  WORKSPACE_CLEANUP_RULE_GRACE_MS
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { BotItemsRemote } from '../../bots/bot-items-ops'
import { BotItemsStore } from '../../bots/bot-items-store'
import { scanWorkspaceCleanup } from '../../ipc/workspace-cleanup/workspace-cleanup-scan'
import type { WorkspaceCleanupBotHoldsRuntime } from '../../ipc/workspace-cleanup/workspace-cleanup-scan-bot-holds'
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

describe('PR 5 manual bot holds and kept-reason receipt visibility', () => {
  it('enforces bot-associated keep causes, manual streaming holds, and deduplicated receipts', async () => {
    const rules = getDefaultWorkspaceCleanupRules()
    const policy = { source: 'global' as const, rules, inactiveActionSupported: true }
    const git = { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW }
    for (const h of [
      'bot-work-active',
      'bot-workspace-shared',
      'bot-storage-unverified'
    ] as const) {
      const inp = { reasons: [], lastActivityAt: OLD, git, blockers: [h] }
      expect(evaluateWorkspaceCleanup({ ...inp, botAssociated: true }, policy, NOW)).toEqual({
        action: 'keep',
        cause: h
      })
      expect(evaluateWorkspaceCleanup(inp, policy, NOW)).toEqual({
        action: 'keep',
        cause: 'no-rule-matched'
      })
    }
    const row = (id: string) => ({
      worktreeId: id,
      repoId: 'r',
      repoName: 'a',
      displayName: id,
      branch: id,
      path: `/${id}`
    })
    const summaryRun = summarizeWorkspaceCleanupRun({
      id: 'r1',
      trigger: 'hourly',
      startedAt: NOW,
      finishedAt: NOW + 1,
      rows: [
        { ...row('r::/p'), outcome: 'kept', keepCause: 'pinned' },
        { ...row('r::/b'), outcome: 'kept', keepCause: 'archive-script', reason: 'bot-workspace' }
      ]
    })
    expect(summaryRun.rows.map((x) => x.worktreeId)).toEqual(['r::/b', 'r::/p'])

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(NOW + 2 * WORKSPACE_CLEANUP_RULE_GRACE_MS)
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-bot-pr5-')))
    const [repoPath, activePath, sharedPath, folderPath] = [
      'repo',
      'active',
      'shared',
      'folder'
    ].map((n) => join(root, n))
    const db = new OrchestrationDb(':memory:')
    const items = BotItemsStore.open(':memory:')
    cleanups.push(
      () => nowSpy.mockRestore(),
      () => db.close(),
      () => items.dispose(),
      () => rmSync(root, { recursive: true, force: true })
    )
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))
    )
    const g = (a: string[]) =>
      execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e', ...a], {
        cwd: repoPath,
        env
      })
    execFileSync('git', ['init', '-b', 'main', repoPath], { env })
    writeFileSync(join(repoPath, 'README.md'), 'init\n')
    for (const args of [
      ['add', '.'],
      ['commit', '-m', 'init'],
      ['worktree', 'add', '-b', 'bot/active', activePath, 'main'],
      ['worktree', 'add', '-b', 'bot/shared', sharedPath, 'main']
    ]) {
      g(args)
    }
    writeFileSync(join(repoPath, 'orca.yaml'), 'scripts:\n  archive: echo teardown\n')

    const repo: Repo = {
      id: 'repo-1',
      path: repoPath,
      displayName: 'app',
      badgeColor: '',
      addedAt: 0
    }
    const folderRepo: Repo = {
      ...repo,
      id: 'folder-1',
      path: folderPath,
      displayName: 'notes',
      kind: 'folder'
    }
    const [activeId, sharedId, folderId] = [
      `${repo.id}::${activePath}`,
      `${repo.id}::${sharedPath}`,
      `${folderRepo.id}::${folderPath}`
    ]
    const ts = new Date(OLD - 30_000).toISOString().replace('T', ' ').slice(0, 19)
    const fx = JSON.stringify([{ kind: 'worktree', id: activeId, action: 'created_child' }])
    db.db.exec(
      `INSERT INTO runs(id,objective) VALUES('run-1','b');` +
        `INSERT INTO dispatch_contexts(id,run_id,task_id,assignee_handle,status,origin_ref) VALUES('d1','run-1','t1','worker:d1','dispatched','bot-item:i1');` +
        `INSERT INTO worker_dispatches(dispatch_id,state,worktree_id,agent_terminal_handle,effects) VALUES('d1','ready','${activeId}','worker:d1','${fx}');` +
        `INSERT INTO worker_terminal_resources(id,origin_dispatch_id,owner_dispatch_id,worktree_id,terminal_handle,ownership_state,release_state,created_at) VALUES('r1','d1','d1','${activeId}','worker:d1','owned','retained','${ts}');`
    )
    items.add(
      {
        ownerBotId: 'b1',
        chatId: 'c1',
        source: { kind: 'home', title: 'H' },
        title: 'N',
        status: 'working',
        links: [{ kind: 'file', ref: join(folderPath, 'p.md') }]
      },
      { kind: 'bot', botId: 'b1', chatId: 'c1' }
    )

    const holdsSpy = vi.fn((q: Parameters<BotItemsStore['activeCleanupHolds']>[0]) =>
      items.activeCleanupHolds(q)
    )
    const listRunsSpy = vi.fn(() => [])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: automation index reads only enabled/workspaceMode/workspaceId/bot.
    const auto = {
      id: 'a1',
      name: 'R',
      enabled: true,
      workspaceMode: 'existing',
      workspaceId: sharedId,
      bot: { botId: 'b1', runsIn: 'existing', resultsTo: 'none' }
    } as unknown as Automation
    const store = partialRuntimeStore({
      getRepos: () => [repo, folderRepo],
      getSettings: () => ({ workspaceCleanupPolicy: rules }),
      getGitHubCache: () => ({ pr: {}, issue: {} }),
      listAutomations: () => [auto],
      listAutomationRuns: listRunsSpy
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual bot-hold scan calls only activeCleanupHolds.
    const remote = {
      activeCleanupHolds: async (q: Parameters<BotItemsStore['activeCleanupHolds']>[0]) =>
        holdsSpy(q)
    } as unknown as BotItemsRemote
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual bot-hold scan calls only existingStore.
    const botItems = { existingStore: async () => remote } as unknown as NonNullable<
      WorkspaceCleanupBotHoldsRuntime['botItems']
    >

    const streamed: string[][] = []
    const scan = await scanWorkspaceCleanup(
      store,
      { includeAllWorkspaces: true, scanId: 's1' },
      {
        getOrchestrationDb: () => db,
        botHoldsRuntime: { botItems },
        onProgress: (p) =>
          p.candidates
            .filter((c) => c.worktreeId === activeId)
            .forEach((c) => streamed.push(c.blockers))
      }
    )
    const byId = new Map(scan.candidates.map((c) => [c.worktreeId, c]))
    expect(byId.get(activeId)?.blockers).toContain('bot-work-active')
    expect(streamed.length > 0 && streamed.every((b) => b.includes('bot-work-active'))).toBe(true)
    expect(byId.get(sharedId)?.blockers).toContain('bot-workspace-shared')
    expect(byId.get(folderId)?.blockers).toContain('bot-workspace-shared')
    expect([holdsSpy.mock.calls.length, listRunsSpy.mock.calls.length]).toEqual([1, 0])
    expect(canQueueWorkspaceCleanupCandidate(byId.get(activeId)!)).toBe(true)
    expect(
      byId.get(activeId)!.blockers.some((b) => WORKSPACE_CLEANUP_BULK_SELECT_EXCLUSIONS.has(b))
    ).toBe(true)
    const corrupt = await scanWorkspaceCleanup(
      store,
      { worktreeIds: [activeId] },
      {
        getOrchestrationDb: () => {
          throw new Error('SQLITE_CORRUPT')
        },
        botHoldsRuntime: {}
      }
    )
    expect(corrupt.candidates[0]?.blockers).toContain('bot-storage-unverified')

    const notifySpy = vi.fn()
    let includeWt = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies only fields/methods invoked by WorkspaceCleanupRunner.
    const summary = {
      workspaceKind: 'git',
      worktreeId: activeId,
      repoId: repo.id,
      path: activePath,
      displayName: 'wt',
      branch: 'refs/heads/bot/active',
      isMainWorktree: false,
      isPinned: false,
      isActive: false,
      isArchived: false,
      createdAt: OLD - 60_000,
      lastActivityAt: OLD,
      unverifiableTerminalCount: 0,
      agents: []
    } as unknown as RuntimeWorktreePsSummary
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies only methods invoked by WorkspaceCleanupRunner.
    const runtime = {
      onClientEvent: () => () => {},
      getWorktreePs: async () => ({ truncated: false, worktrees: includeWt ? [summary] : [] }),
      getExistingOrchestrationDb: () => db,
      listConnectedClientSessions: () => [],
      listTerminals: async () => ({ terminals: [], truncated: false }),
      getLocalProvider: () => ({ listProcesses: async () => [] }),
      notifyWorkspaceCleanupRunFinished: notifySpy
    } as unknown as OrcaRuntimeService
    const runner = new WorkspaceCleanupRunner({ runtime, store, historyDirectory: root })
    runner.start()
    cleanups.push(() => runner.stop())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test drives private scheduled execute() directly.
    const runnerInternal = runner as unknown as {
      execute: (x: 'startup' | 'hourly') => Promise<unknown>
    }
    const exec = (t: 'startup' | 'hourly') => runnerInternal.execute(t)

    await exec('startup')
    expect((await readWorkspaceCleanupRunHistory(root))[0]?.rows[0]).toMatchObject({
      outcome: 'kept',
      keepCause: 'bot-work-active'
    })
    await exec('hourly')
    expect([
      notifySpy.mock.calls.length,
      (await readWorkspaceCleanupRunHistory(root)).length
    ]).toEqual([1, 1])
    includeWt = false
    await exec('hourly')
    includeWt = true
    await exec('hourly')
    expect(await readWorkspaceCleanupRunHistory(root)).toHaveLength(2)
    db.db.exec(
      `UPDATE dispatch_contexts SET status='completed' WHERE id='d1'; UPDATE worker_dispatches SET state='succeeded' WHERE dispatch_id='d1'; UPDATE worker_terminal_resources SET ownership_state='released',release_state='released' WHERE id='r1';`
    )
    await exec('hourly')
    expect((await readWorkspaceCleanupRunHistory(root))[0]?.rows[0]).toMatchObject({
      outcome: 'kept',
      keepCause: 'archive-script',
      reason: 'bot-workspace'
    })
    await exec('hourly')
    expect(await readWorkspaceCleanupRunHistory(root)).toHaveLength(3)
    await runner.runNow('run-now')
    expect(await readWorkspaceCleanupRunHistory(root)).toHaveLength(4)
  })
})
