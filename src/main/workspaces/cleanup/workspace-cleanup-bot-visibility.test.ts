import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  evaluateWorkspaceCleanup,
  WORKSPACE_CLEANUP_RULE_GRACE_MS
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { composeWorktreeId } from '../../../shared/worktree/id'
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
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

const NOW = Date.now()
const OLD = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000

describe('manual bot holds and kept-reason receipt visibility', () => {
  it('enforces bot keep causes, coalesced manual holds, abort cancellation, and deduped receipts', async () => {
    const rules = getDefaultWorkspaceCleanupRules()
    const policy = { source: 'global' as const, rules, inactiveActionSupported: true }
    const git = { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW }
    expect(
      evaluateWorkspaceCleanup(
        { reasons: [], lastActivityAt: OLD, git, blockers: ['bot-work-active'] },
        policy,
        NOW
      )
    ).toEqual({ action: 'keep', cause: 'no-rule-matched' })

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(NOW + 2 * WORKSPACE_CLEANUP_RULE_GRACE_MS)
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-bot-pr5-')))
    const db = new OrchestrationDb(':memory:')
    const items = BotItemsStore.open(':memory:')
    let runner: WorkspaceCleanupRunner | undefined
    try {
      const repoPath = join(root, 'r')
      // Why: the scan's Git inherits this process's Git env (vitest setup already drops hook repo vars), so
      // the fixture must too, or a GIT_CONFIG_GLOBAL autocrlf split leaves fresh checkouts dirty to the scan.
      const g = (a: string[], cwd = repoPath) =>
        execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e', ...a], {
          cwd,
          encoding: 'utf8'
        }).trim()
      // Why: the scan ids worktrees by Git's checkout spelling (C:/… under Git for Windows), not node:path's.
      const addWorktree = (branch: string, checkoutPath: string) => {
        g(['worktree', 'add', '-b', branch, checkoutPath, 'main'])
        return g(['rev-parse', '--show-toplevel'], checkoutPath)
      }
      execFileSync('git', ['init', '-b', 'main', repoPath])
      writeFileSync(join(repoPath, 'README.md'), 'init\n')
      g(['add', '.'])
      g(['commit', '-m', 'init'])
      const activePath = addWorktree('bot/active', join(root, 'a'))
      const sharedPath = addWorktree('bot/shared', join(root, 's'))
      writeFileSync(join(repoPath, 'orca.yaml'), 'scripts:\n  archive: echo teardown\n')

      const repo: Repo = { id: 'r1', path: repoPath, displayName: 'a', badgeColor: '', addedAt: 0 }
      const activeId = composeWorktreeId(repo.id, activePath)
      const sharedId = composeWorktreeId(repo.id, sharedPath)
      const ts = new Date(OLD - 30_000).toISOString().replace('T', ' ').slice(0, 19)
      const sql = (q: string, ...p: string[]) => db.db.prepare(q).run(...p)
      db.db.exec(
        `INSERT INTO runs(id,objective) VALUES('run-1','b');INSERT INTO dispatch_contexts(id,run_id,task_id,assignee_handle,status,origin_ref) VALUES('d1','run-1','t1','worker:d1','dispatched','bot-item:i1');`
      )
      sql(
        `INSERT INTO worker_dispatches(dispatch_id,state,worktree_id,agent_terminal_handle,effects) VALUES('d1','ready',?,'worker:d1',?)`,
        activeId,
        JSON.stringify([{ kind: 'worktree', id: activeId, action: 'created_child' }])
      )
      sql(
        `INSERT INTO worker_terminal_resources(id,origin_dispatch_id,owner_dispatch_id,worktree_id,terminal_handle,ownership_state,release_state,created_at) VALUES('r1','d1','d1',?,'worker:d1','owned','retained',?)`,
        activeId,
        ts
      )
      items.add(
        {
          ownerBotId: 'b1',
          chatId: 'c1',
          source: { kind: 'home', title: 'H' },
          title: 'N',
          status: 'working',
          links: [{ kind: 'pr', ref: 'o/a#42' }]
        },
        { kind: 'bot', botId: 'b1', chatId: 'c1' }
      )

      const holdsSpy = vi.fn(async (q: Parameters<BotItemsStore['activeCleanupHolds']>[0]) =>
        q.prs.includes('o/a#99')
          ? { verified: false as const, dispatches: [], prs: [], automations: [], files: [] }
          : items.activeCleanupHolds(q)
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
        getProjects: () => [],
        getRepos: () => [repo],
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
      const onProgress = (ev: { candidates: { worktreeId: string; blockers: string[] }[] }) =>
        ev.candidates
          .filter((c) => c.worktreeId === activeId)
          .forEach((c) => streamed.push(c.blockers))
      const scan = await scanWorkspaceCleanup(
        store,
        { includeAllWorkspaces: true, scanId: 's1' },
        { getOrchestrationDb: () => db, botHoldsRuntime: { botItems }, onProgress }
      )
      const byId = new Map(scan.candidates.map((c) => [c.worktreeId, c]))
      expect(byId.get(activeId)?.blockers).toContain('bot-work-active')
      expect(streamed.length > 0 && streamed.every((b) => b.includes('bot-work-active'))).toBe(true)
      expect(byId.get(sharedId)?.blockers).toContain('bot-workspace-shared')
      expect([holdsSpy.mock.calls.length, listRunsSpy.mock.calls.length]).toEqual([1, 0])

      const ac = new AbortController()
      ac.abort()
      await expect(
        readBotOrchestrationSnapshotOffThread({
          getOrchestrationDb: () => db,
          worktreeIds: [activeId],
          readBots: () => [],
          signal: ac.signal
        })
      ).rejects.toBeInstanceOf(WorkspaceCleanupScanCancelledError)

      const shared = byId.get(sharedId)!
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: snapshot reads only candidate worktree fields.
      const wt = { ...shared, id: sharedId, branch: 'refs/heads/b' } as unknown as Worktree
      const mkPr = (n: number, b: string): PRInfo => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PR ref lookup reads only url/number/state/headRefName.
        return {
          number: n,
          state: 'open',
          url: `https://github.com/o/a/pull/${n}`,
          headRefName: b
        } as unknown as PRInfo
      }
      const prCache = {
        [`${repo.id}::bot/pr`]: { data: mkPr(42, 'bot/pr') },
        [`${repo.id}::bot/bad`]: { data: mkPr(99, 'bot/bad') }
      }
      const snap = await collectManualScanBotHoldsSnapshot({
        store,
        runtime: { botItems },
        getOrchestrationDb: () => null,
        prCache,
        entries: [{ repo, worktree: wt }],
        scannedAt: NOW
      })
      const ann = (b: string) =>
        snap!.annotateCandidate(repo, { ...shared, branch: b, blockers: [] })
      const before = holdsSpy.mock.calls.length
      const [c1, c2] = await Promise.all([ann('bot/pr'), ann('bot/pr')])
      const [u1, u2] = [await ann('bot/bad'), await ann('bot/bad')]
      expect([
        [c1, c2].every((c) => c.blockers.includes('bot-work-active')),
        [u1, u2].every((c) => c.blockers.includes('bot-storage-unverified')),
        holdsSpy.mock.calls.length - before
      ]).toEqual([true, true, 2])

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
        getCrewReadModelHost: () => ({ orchestrationDbChanges: db.crewChanges }),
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
      const run = async (t: 'startup' | 'hourly') => {
        await execRunner.execute(t)
        return readWorkspaceCleanupRunHistory(root)
      }
      expect((await run('startup'))[0]?.rows[0]?.keepCause).toBe('bot-work-active')
      expect([notifySpy.mock.calls.length, (await run('hourly')).length]).toEqual([1, 1])
      includeWt = false
      await run('hourly')
      includeWt = true
      expect(await run('hourly')).toHaveLength(2)
      db.db.exec(
        `UPDATE dispatch_contexts SET status='completed';UPDATE worker_dispatches SET state='succeeded';UPDATE worker_terminal_resources SET ownership_state='released',release_state='released';`
      )
      expect((await run('hourly'))[0]?.rows[0]?.keepCause).toBe('archive-script')
      expect(await run('hourly')).toHaveLength(3)
      await runner.runNow('run-now')
      expect(await readWorkspaceCleanupRunHistory(root)).toHaveLength(4)
    } finally {
      runner?.stop()
      nowSpy.mockRestore()
      db.close()
      items.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
