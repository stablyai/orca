import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorkspaceCleanupRun } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { BotItemsStore } from '../../bots/bot-items-store'
import { BOT_ITEMS_OPS, callBotItemsOp, type BotItemsRemote } from '../../bots/bot-items-ops'
import { BotItemsHost, type BotItemsHostDeps } from '../../bots/bot-items-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { workspaceLifecycleKey } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import type { RemoveManagedWorktreeOptions } from '../../runtime/workspaces/catalog/runtime-worktree-selection'
import { removeWorktree } from '../../git/worktrees/removal/worktree-removal'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'
import { readWorkspaceCleanupRunHistory } from './workspace-cleanup-run-history'
import {
  createRepoWithSquashedFeature,
  disposeCleanupScenarios,
  git,
  seedSettledBotWorker
} from './workspace-cleanup-removal-scenario.test-fixture'

const NOW = 2_000_000_000_000
const closeAll: (() => void)[] = []
afterEach(() => {
  for (const close of closeAll.splice(0).toReversed()) {
    close()
  }
  disposeCleanupScenarios()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

function scenario(names: readonly string[]) {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  const worktrees = names.map((name) => {
    const entry = createRepoWithSquashedFeature(name, true)
    git(entry.worktreePath, ['reset', '--hard', 'main'])
    git(entry.repo.path, ['update-ref', 'refs/remotes/origin/main', 'main'])
    return { ...entry, repo: { ...entry.repo, worktreeBaseRef: 'origin/main' }, name }
  })
  const db = new OrchestrationDb(':memory:')
  const items = BotItemsStore.open(':memory:')
  closeAll.push(
    () => db.close(),
    () => items.dispose()
  )
  for (const entry of worktrees) {
    seedSettledBotWorker(db, entry.name, entry.worktreeId, undefined)
  }
  db.db.exec(
    "UPDATE worker_terminal_resources SET ownership_state = 'owned', release_state = 'not_requested'"
  )
  const events = new Set<(event: RuntimeClientEvent) => void>()
  let mailAccepted = true
  const receipts: Omit<WorkspaceCleanupRun, 'rows'>[] = []
  const nextRun = async (): Promise<Omit<WorkspaceCleanupRun, 'rows'>> => {
    await expect.poll(() => receipts.length, { timeout: 10_000 }).toBeGreaterThan(0)
    return receipts.shift()!
  }
  vi.stubEnv('ORCA_USER_DATA_PATH', dirname(worktrees[0]!.repo.path))
  const itemHost = new BotItemsHost({
    db: {
      items: (_path, around = (_op, run) => run()) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the in-process worker transport uses the real operation dispatcher and each method's arguments.
        Object.fromEntries(
          BOT_ITEMS_OPS.map((op) => [
            op,
            (...args: unknown[]) => around(op, async () => callBotItemsOp(items, op, args), args)
          ])
        ) as BotItemsRemote,
      dispose: () => {}
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no worker-link hydration is requested; the item host only reads its database here.
    workRuntime: { getOrchestrationDb: () => db } as BotItemsHostDeps['workRuntime'],
    bots: () => [],
    githubCache: () => ({ pr: {}, issue: {} }),
    automations: () => [],
    chatTitle: () => null,
    chatExists: () => true,
    chatRoot: (id) => id,
    threadChats: () => [],
    automationRunChats: () => [],
    notify: (scope) => {
      for (const listener of events) {
        listener({ type: 'botsChanged', ...scope })
      }
    },
    sendMail: async () => mailAccepted
  })
  itemHost.store(false)
  closeAll.push(() => itemHost.dispose())
  const lifecycle = new WorkspaceLifecycleQueue()
  const store = partialRuntimeStore({
    getRepos: () => worktrees.map(({ repo }) => repo),
    getSettings: () => ({
      workspaceCleanupPolicy: {
        ...getDefaultWorkspaceCleanupRules(),
        orchestrationWorkers: { enabled: true }
      }
    })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host adapter supplies cleanup's services; SQLite, the lifecycle queue and Git removal remain real.
  const runtime = {
    onClientEvent: (listener: (event: RuntimeClientEvent) => void) => {
      events.add(listener)
      return () => events.delete(listener)
    },
    getCrewReadModelHost: () => ({ orchestrationDbChanges: db.crewChanges }),
    getExistingOrchestrationDb: () => db,
    botItems: itemHost,
    getWorktreePs: async (
      _limit: number,
      _defaults: boolean,
      _wait: boolean,
      worktreeId?: string
    ) => ({
      truncated: false,
      worktrees: worktrees
        .filter(
          (entry) =>
            existsSync(entry.worktreePath) && (!worktreeId || entry.worktreeId === worktreeId)
        )
        .map(
          (entry) =>
            ({
              workspaceKind: 'git',
              worktreeId: entry.worktreeId,
              repoId: entry.repo.id,
              path: entry.worktreePath,
              branch: `refs/heads/${entry.name}`,
              displayName: entry.name,
              isMainWorktree: false,
              isPinned: false,
              isActive: false,
              isArchived: false,
              createdAt: NOW - 3 * 60 * 60_000,
              lastActivityAt: NOW - 2 * 60 * 60_000,
              unverifiableTerminalCount: 0,
              agents: []
            }) satisfies RuntimeWorktreePsSummary
        )
    }),
    listConnectedClientSessions: () => [],
    listTerminals: async () => ({ terminals: [], truncated: false }),
    getLocalProvider: () => ({ listProcesses: async () => [] }),
    workspaceLifecycle: lifecycle,
    removeManagedWorktree: async (selector: string, options: RemoveManagedWorktreeOptions = {}) => {
      const entry = worktrees.find((item) => selector === `id:${item.worktreeId}`)!
      await options.beforePtyStop?.()
      return removeWorktree(
        entry.repo.path,
        entry.worktreePath,
        false,
        options.verifiedMergedBranch ? { verifiedMergedBranch: options.verifiedMergedBranch } : {}
      )
    },
    notifyWorkspaceCleanupRunFinished: (run: Omit<WorkspaceCleanupRun, 'rows'>) => {
      receipts.push(run)
    }
  } as unknown as OrcaRuntimeService
  const historyDirectory = dirname(worktrees[0]!.repo.path)
  const runner = new WorkspaceCleanupRunner({ runtime, store, historyDirectory })
  closeAll.push(() => runner.stop())
  const release = (name: string) => {
    db.requestWorkerTerminalRelease(name)
    db.settleWorkerTerminalRelease(`res-${name}`, name)
  }
  const itemChanged = (uid: string) => {
    itemHost.changed([items.get(uid)!])
  }
  return {
    db,
    items,
    itemHost,
    acceptMail: (accepted: boolean) => {
      mailAccepted = accepted
    },
    worktrees,
    lifecycle,
    runner,
    nextRun,
    release,
    itemChanged,
    historyDirectory
  }
}

it('checks committed releases only, preserving rolled-back and unrelated workspaces and stopping queued work', async () => {
  const s = scenario(['rolled-back', 'released', 'old-release', 'stopped'])
  const processIncarnation = 'cleanup:4a653991-4168-4e21-8e11-54eb43bbbc26'
  s.db.db
    .prepare('UPDATE worker_terminal_resources SET process_incarnation = ? WHERE id = ?')
    .run(processIncarnation, 'res-released')
  s.release('old-release')
  s.runner.start()
  s.db.requestWorkerTerminalRelease('rolled-back')
  s.db.db.exec('BEGIN')
  s.db.settleWorkerTerminalRelease('res-rolled-back', 'rolled-back')
  s.db.db.exec('ROLLBACK')
  expect(
    s.db.settleDeadWorkerTerminalReleases([
      {
        requestingDispatchId: 'released',
        resourceId: 'res-released',
        processIncarnation,
        hostScope: null
      }
    ])
  ).toBe(1)
  expect(s.db.getWorkerTerminalResource('res-released')?.release_state).toBe('released')
  await expect.poll(() => existsSync(s.worktrees[1]!.worktreePath), { timeout: 10_000 }).toBe(false)
  const released = await s.nextRun()
  expect(
    released,
    JSON.stringify(await readWorkspaceCleanupRunHistory(s.historyDirectory))
  ).toMatchObject({
    trigger: 'work-settled',
    counts: { removed: 1, kept: 0, failed: 0 }
  })
  expect(s.worktrees.map((entry) => existsSync(entry.worktreePath))).toEqual([
    true,
    false,
    true,
    true
  ])
  expect(s.db.getWorkerTerminalResource('res-rolled-back')?.release_state).toBe('requested')
  s.db.settleWorkerTerminalRelease('res-rolled-back', 'rolled-back')
  expect((await s.nextRun()).counts.removed).toBe(1)
  expect(s.worktrees.map((entry) => existsSync(entry.worktreePath))).toEqual([
    false,
    false,
    true,
    true
  ])
  s.release('stopped')
  s.runner.stop()
  await Promise.resolve()
  expect(existsSync(s.worktrees[3]!.worktreePath)).toBe(true)
})

it('keeps open-item and local-file holds, then checks the last closed item without sweeping unrelated work', async () => {
  const s = scenario(['held', 'dirty', 'untracked', 'unrelated'])
  const actor = { kind: 'bot', botId: 'bot', chatId: 'chat' } as const
  const linked = ['first', 'last'].map(
    (title) =>
      s.items.add(
        {
          ownerBotId: 'bot',
          chatId: 'chat',
          source: { kind: 'chat', title: 'Chat' },
          title,
          status: 'working',
          links: [{ kind: 'dispatch', ref: 'held' }]
        },
        actor
      ).uid
  )
  writeFileSync(join(s.worktrees[1]!.worktreePath, 'file.txt'), 'local changes\n')
  writeFileSync(join(s.worktrees[2]!.worktreePath, 'new.txt'), 'untracked work\n')
  s.release('unrelated')
  s.runner.start()
  for (const name of ['held', 'dirty', 'untracked']) {
    s.release(name)
  }
  expect(await s.nextRun()).toMatchObject({ counts: { removed: 0, kept: 3, failed: 0 } })
  s.items.close(linked[0]!, 'done', undefined, actor)
  s.itemChanged(linked[0]!)
  expect(await s.nextRun()).toMatchObject({ counts: { removed: 0, kept: 1, failed: 0 } })
  s.items.close(linked[1]!, 'done', undefined, { ...actor, chatId: 'other-chat' })
  s.itemChanged(linked[1]!)
  expect(await s.nextRun()).toMatchObject({ counts: { removed: 0, kept: 1, failed: 0 } })
  s.acceptMail(false)
  await s.itemHost.sendOwedMail()
  expect(existsSync(s.worktrees[0]!.worktreePath)).toBe(true)
  expect(
    s.items.activeCleanupHolds({ dispatches: ['held'], prs: [], automations: [] }).dispatches
  ).toEqual(['held'])
  s.acceptMail(true)
  await s.itemHost.sendOwedMail()
  expect(await s.nextRun()).toMatchObject({ counts: { removed: 1, kept: 0, failed: 0 } })
  expect(s.worktrees.map((entry) => existsSync(entry.worktreePath))).toEqual([
    false,
    true,
    true,
    true
  ])
  expect(readFileSync(join(s.worktrees[1]!.worktreePath, 'file.txt'), 'utf8')).toBe(
    'local changes\n'
  )
  expect(readFileSync(join(s.worktrees[2]!.worktreePath, 'new.txt'), 'utf8')).toBe(
    'untracked work\n'
  )
  const rows = (await readWorkspaceCleanupRunHistory(s.historyDirectory)).flatMap((run) => run.rows)
  expect(rows.some((row) => row.worktreeId === s.worktrees[3]!.worktreeId)).toBe(false)
})

it('serializes a queued release with a full manual run and does not lose another release while waiting', async () => {
  const s = scenario(['first-release', 'later-release', 'already-released'])
  s.release('already-released')
  const key = workspaceLifecycleKey('local', s.worktrees[0]!.worktreeId)
  const unblock = Promise.withResolvers<void>()
  const sleep = s.lifecycle.submit(key, { kind: 'sleep', run: () => unblock.promise })
  try {
    s.runner.start()
    s.release('first-release')
    await expect.poll(() => s.lifecycle.hints()[key]?.kind, { timeout: 10_000 }).toBe('delete')
    const manual = s.runner.runNow('cli')
    s.release('later-release')
    unblock.resolve()
    expect(await manual).toMatchObject({
      trigger: 'cli',
      counts: { removed: 2, kept: 0, failed: 0 }
    })
    expect(await s.nextRun()).toMatchObject({ trigger: 'work-settled', counts: { removed: 1 } })
    expect(await s.nextRun()).toMatchObject({ trigger: 'cli', counts: { removed: 2 } })
    expect(await s.nextRun()).toMatchObject({
      trigger: 'work-settled',
      counts: { removed: 0, failed: 0 }
    })
    expect(s.worktrees.map((entry) => existsSync(entry.worktreePath))).toEqual([
      false,
      false,
      false
    ])
  } finally {
    unblock.resolve()
    await sleep
  }
})
