import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  evaluateWorkspaceCleanup,
  WORKSPACE_CLEANUP_RULE_GRACE_MS
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { Worktree } from '../../../shared/worktree/types'
import { BotItemsStore } from '../../bots/bot-items-store'
import { scanWorkspaceCleanup } from '../../ipc/workspace-cleanup/workspace-cleanup-scan'
import {
  collectManualScanBotHoldsSnapshot,
  type WorkspaceCleanupBotHoldsRuntime
} from '../../ipc/workspace-cleanup/workspace-cleanup-scan-bot-holds'
import { WorkspaceCleanupScanCancelledError } from '../../ipc/workspace-cleanup/workspace-cleanup-scan-primitives'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readBotOrchestrationSnapshotOffThread } from './workspace-cleanup-bot-orchestration'
import { readWorkspaceCleanupRunHistory } from './workspace-cleanup-run-history'
import { summarizeWorkspaceCleanupRun } from './workspace-cleanup-run-summary'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

const NOW = Date.now()
const OLD = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000

describe('PR 5 manual bot holds and kept-reason receipt visibility', () => {
  it('enforces bot keep causes, streaming/live-PR manual holds, abort cancellation, and deduped receipts', async () => {
    const rules = getDefaultWorkspaceCleanupRules()
    const policy = { source: 'global' as const, rules, inactiveActionSupported: true }
    const git = { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW }
    for (const h of ['bot-work-active', 'bot-storage-unverified'] as const) {
      const inp = { reasons: [], lastActivityAt: OLD, git, blockers: [h] }
      expect([
        evaluateWorkspaceCleanup({ ...inp, botAssociated: true }, policy, NOW),
        evaluateWorkspaceCleanup(inp, policy, NOW)
      ]).toEqual([
        { action: 'keep', cause: h },
        { action: 'keep', cause: 'no-rule-matched' }
      ])
    }
    const r = { repoId: 'r', repoName: 'a', displayName: 'w', branch: 'b', path: '/w' }
    const rows = [
      { ...r, worktreeId: 'r::/p', outcome: 'kept' as const, keepCause: 'pinned' as const },
      {
        ...r,
        worktreeId: 'r::/b',
        outcome: 'kept' as const,
        keepCause: 'archive-script' as const,
        reason: 'bot-workspace' as const
      }
    ]
    const sum = summarizeWorkspaceCleanupRun({
      id: 'r1',
      trigger: 'hourly',
      startedAt: NOW,
      finishedAt: NOW + 1,
      rows
    })
    expect(sum.rows.map((x) => x.worktreeId)).toEqual(['r::/b', 'r::/p'])

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(NOW + 2 * WORKSPACE_CLEANUP_RULE_GRACE_MS)
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-bot-pr5-')))
    const db = new OrchestrationDb(':memory:')
    const items = BotItemsStore.open(':memory:')
    let runner: WorkspaceCleanupRunner | undefined
    try {
      const [repoPath, activePath, sharedPath, folderPath] = 'repo active shared folder'
        .split(' ')
        .map((n) => join(root, n))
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
      g(['add', '.'])
      g(['commit', '-m', 'init'])
      g(['worktree', 'add', '-b', 'bot/active', activePath, 'main'])
      g(['worktree', 'add', '-b', 'bot/shared', sharedPath, 'main'])
      writeFileSync(join(repoPath, 'orca.yaml'), 'scripts:\n  archive: echo teardown\n')

      const repo: Repo = { id: 'r1', path: repoPath, displayName: 'a', badgeColor: '', addedAt: 0 }
      const folderRepo: Repo = { ...repo, id: 'f1', path: folderPath, kind: 'folder' }
      const activeId = `${repo.id}::${activePath}`
      const sharedId = `${repo.id}::${sharedPath}`
      const folderId = `${folderRepo.id}::${folderPath}`
      const ts = new Date(OLD - 30_000).toISOString().replace('T', ' ').slice(0, 19)
      const fx = JSON.stringify([{ kind: 'worktree', id: activeId, action: 'created_child' }])
      db.db.exec(
        `INSERT INTO runs(id,objective) VALUES('run-1','b');INSERT INTO dispatch_contexts(id,run_id,task_id,assignee_handle,status,origin_ref) VALUES('d1','run-1','t1','worker:d1','dispatched','bot-item:i1');INSERT INTO worker_dispatches(dispatch_id,state,worktree_id,agent_terminal_handle,effects) VALUES('d1','ready','${activeId}','worker:d1','${fx}');INSERT INTO worker_terminal_resources(id,origin_dispatch_id,owner_dispatch_id,worktree_id,terminal_handle,ownership_state,release_state,created_at) VALUES('r1','d1','d1','${activeId}','worker:d1','owned','retained','${ts}');`
      )
      items.add(
        {
          ownerBotId: 'b1',
          chatId: 'c1',
          source: { kind: 'home', title: 'H' },
          title: 'N',
          status: 'working',
          links: [
            { kind: 'file', ref: join(folderPath, 'p.md') },
            { kind: 'pr', ref: 'o/a#42' }
          ]
        },
        { kind: 'bot', botId: 'b1', chatId: 'c1' }
      )

      const holdsSpy = vi.fn(async (q: Parameters<BotItemsStore['activeCleanupHolds']>[0]) =>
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual bot-hold scan calls only existingStore -> activeCleanupHolds.
      const botItems = {
        existingStore: async () => ({ activeCleanupHolds: holdsSpy })
      } as unknown as NonNullable<WorkspaceCleanupBotHoldsRuntime['botItems']>

      const streamed: string[][] = []
      const scan = await scanWorkspaceCleanup(
        store,
        { includeAllWorkspaces: true, scanId: 's1' },
        {
          getOrchestrationDb: () => db,
          botHoldsRuntime: { botItems },
          onProgress: (ev) =>
            ev.candidates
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

      const aborted = new AbortController()
      aborted.abort()
      await expect(
        readBotOrchestrationSnapshotOffThread({
          getOrchestrationDb: () => db,
          worktreeIds: [activeId],
          readBots: () => [],
          signal: aborted.signal
        })
      ).rejects.toBeInstanceOf(WorkspaceCleanupScanCancelledError)

      const shared = byId.get(sharedId)!
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: snapshot reads only candidate worktree fields.
      const staleWt = {
        ...shared,
        id: sharedId,
        branch: 'refs/heads/bot/stale'
      } as unknown as Worktree
      const pr = {
        number: 42,
        state: 'open' as const,
        title: 'P',
        url: 'https://github.com/o/a/pull/42',
        headRefName: 'bot/pr',
        checksStatus: 'neutral' as const,
        updatedAt: '',
        mergeable: 'UNKNOWN' as const
      }
      const snap = await collectManualScanBotHoldsSnapshot({
        store,
        runtime: { botItems },
        getOrchestrationDb: () => null,
        prCache: { [`${repo.id}::bot/pr`]: { data: pr } },
        entries: [{ repo, worktree: staleWt }],
        scannedAt: NOW
      })
      expect(
        (await snap!.annotateCandidate(repo, { ...shared, branch: 'bot/pr', blockers: [] }))
          .blockers
      ).toContain('bot-work-active')

      const notifySpy = vi.fn()
      let includeWt = true
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies only fields invoked by WorkspaceCleanupRunner.
      const summary = {
        ...byId.get(activeId)!,
        workspaceKind: 'git',
        branch: 'refs/heads/bot/active',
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
      runner = new WorkspaceCleanupRunner({ runtime, store, historyDirectory: root })
      runner.start()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test drives private scheduled execute() directly.
      const execRunner = runner as unknown as {
        execute: (x: 'startup' | 'hourly') => Promise<unknown>
      }
      const hist = () => readWorkspaceCleanupRunHistory(root)
      await execRunner.execute('startup')
      expect((await hist())[0]?.rows[0]?.keepCause).toBe('bot-work-active')
      await execRunner.execute('hourly')
      expect([notifySpy.mock.calls.length, (await hist()).length]).toEqual([1, 1])
      includeWt = false
      await execRunner.execute('hourly')
      includeWt = true
      await execRunner.execute('hourly')
      expect(await hist()).toHaveLength(2)
      db.db.exec(
        `UPDATE dispatch_contexts SET status='completed';UPDATE worker_dispatches SET state='succeeded';UPDATE worker_terminal_resources SET ownership_state='released',release_state='released';`
      )
      await execRunner.execute('hourly')
      expect((await hist())[0]?.rows[0]).toMatchObject({
        keepCause: 'archive-script',
        reason: 'bot-workspace'
      })
      await execRunner.execute('hourly')
      expect(await hist()).toHaveLength(3)
      await runner.runNow('run-now')
      expect(await hist()).toHaveLength(4)
    } finally {
      runner?.stop()
      nowSpy.mockRestore()
      db.close()
      items.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
