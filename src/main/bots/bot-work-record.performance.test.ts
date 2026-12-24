// Incident (1.4.283-hourly): `orca-bots-db` hit 88,698 sends in 22m (67-140/sec) on a bot with
// 2,269 open `bot_work` rows (1,982 local + 287 remote): `BotWorkRecord.checkAll` ran N serial
// `isOpen` worker RPCs, `workspaceReader` did not share an `exists` map (thousands of `existsSync`
// calls), `readBotActiveWork` probed remote/failed/non-PR completed workspaces that
// `botActiveWorkSection` discards, and `createBotActiveWorkReader` stacked overlapping scans once
// a slow scan outlived the 15s cache window after `withTimeout(..., 1500)` expired.
// This contract enforces O(1) store RPCs for 200+ rows, path-level `existsSync` deduplication,
// skipped remote/unneeded workspace probes in active-work reads, and in-flight read coalescing.
import type * as NodeFsPromises from 'node:fs/promises'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Worktree } from '../../shared/worktree/types'
import { inProcessWorker } from '../worker-threads/in-process-worker.test-fixture'
import { botActiveWorkSection } from './bot-active-work'
import { createBotActiveWorkReader } from './bot-active-work-read'
import { botWorkStoreFile } from './bot-work-ops'
import { BotWorkRecord, type BotWorkWorker, type BotWorkWorkspace } from './bot-work-record'
import { workspaceReader, type BotWorkRuntime } from './bot-work-runtime'
import { readServerOwnedWorkers } from './bot-work-server-owned-worker'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { BotsDbWorkerClient } from './db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from './db-worker/bots-db-worker-entry'
import type { BotsDbWorkerRequest } from './db-worker/bots-db-worker-protocol'

const fsAccessSpy = vi.hoisted(() => vi.fn<(path: string) => void>())

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
    access: (target: Parameters<typeof actual.access>[0], mode?: number) => {
      fsAccessSpy(String(target))
      return actual.access(target, mode)
    }
  }
})

const makeWorker = (dispatchId: string, overrides: Partial<BotWorkWorker> = {}): BotWorkWorker => ({
  dispatchId,
  taskId: `task-${dispatchId}`,
  title: `work ${dispatchId}`,
  agent: 'codex',
  state: 'working',
  stopped: false,
  startFailed: false,
  host: 'local',
  hostName: null,
  worktreeId: null,
  startedAt: 1_000,
  settledAt: null,
  ...overrides
})

const makeWorkspace = (overrides: Partial<BotWorkWorkspace> = {}): BotWorkWorkspace => ({
  name: 'feat-branch',
  branch: 'feat-branch',
  head: 'abc123',
  pullRequest: null,
  ...overrides
})

const OPEN_PR = {
  number: 42,
  url: 'https://github.com/acme/repo/pull/42',
  state: 'open' as const,
  checks: 'pending' as const,
  review: null,
  headSha: 'abc123'
}

describe('bot_work open-row storm performance contract', () => {
  const dirs: string[] = []
  const disposables: { dispose: () => void }[] = []

  afterEach(() => {
    vi.useRealTimers()
    fsAccessSpy.mockReset()
    for (const item of disposables.splice(0)) {
      item.dispose()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function openCountedWorkerStore() {
    const dir = mkdtempSync(join(tmpdir(), 'bot-work-perf-'))
    dirs.push(dir)
    const ops: string[] = []
    const transport = inProcessWorker((request: BotsDbWorkerRequest) => {
      ops.push(`${request.store}.${request.op}`)
      return handleBotsDbRequest(request)
    })
    const client = new BotsDbWorkerClient(transport.factory)
    disposables.push({
      dispose: () => {
        client.dispose()
        closeBotsDbStores()
      }
    })
    return { store: client.work(botWorkStoreFile(dir)), ops }
  }

  it('lists 200 open bot_work rows in O(1) (<= 3) orca-bots-db store calls instead of N+1 isOpen RPCs', async () => {
    const { store, ops } = openCountedWorkerStore()
    for (let i = 0; i < 200; i += 1) {
      await store.makeCurrent(
        {
          botId: 'bot-1',
          address: { source: 'slack', externalId: `T1:C1:${i}.0` },
          taskId: `task-${i}`,
          dispatchId: `dispatch-${i}`,
          host: 'local'
        },
        1_000 + i
      )
    }

    const mkRecord = (stoppedBefore: number) =>
      new BotWorkRecord({
        store: () => store,
        workers: async (ids) =>
          new Map(
            ids.map((id) => [
              id,
              makeWorker(id, { stopped: Number(id.replace('dispatch-', '')) < stoppedBefore })
            ])
          ),
        workspaces: () => async () => makeWorkspace(),
        conversationTitle: () => 'Slack thread',
        turnAddress: async () => null
      })

    ops.length = 0
    const listed = await mkRecord(0).list('bot-1')
    expect(listed).toHaveLength(200)
    expect([listed[0]?.dispatchId, listed[199]?.dispatchId]).toEqual(['dispatch-199', 'dispatch-0'])
    expect(ops).toEqual(['work.liveRows', 'work.isOpenBatch'])

    ops.length = 0
    const afterCloses = await mkRecord(20).list('bot-1')
    expect(afterCloses).toHaveLength(180)
    expect(ops).toEqual(['work.liveRows', 'work.closeBatch', 'work.isOpenBatch'])
  })

  // #48001: Keep --all from starting up to 50 remote workspace reads at once.
  it('reads closed workspaces concurrently within the live-read limit and keeps newest first', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 100 })
    const { store } = openCountedWorkerStore()
    const ids = Array.from({ length: 12 }, (_, i) => String(i))
    for (const [i, id] of ids.entries()) {
      const ref = await store.makeCurrent(
        {
          botId: 'bot-1',
          address: { source: 'chat', externalId: id },
          taskId: id,
          dispatchId: id,
          host: 'remote'
        },
        i
      )
      if (!ref) {
        throw new Error('Missing history fixture row')
      }
      await store.close(ref, 'stopped', i + 1)
    }

    let active = 0
    let peak = 0
    const record = new BotWorkRecord({
      store: () => store,
      workers: async (wanted) =>
        new Map(wanted.map((id) => [id, makeWorker(id, { host: 'remote' })])),
      workspaces: () => async (worker) => {
        active += 1
        peak = Math.max(peak, active)
        await new Promise<void>((done) => setImmediate(done))
        if (worker.dispatchId === '11') {
          await new Promise<void>((done) => setImmediate(done))
        }
        active -= 1
        return null
      },
      conversationTitle: () => null,
      turnAddress: async () => null
    })

    const items = await record.list('bot-1', true)
    expect(items.map((item) => item.dispatchId)).toEqual(ids.toReversed())
    expect(peak).toBe(8)
  })

  it('deduplicates async access checks per unique path and skips showManagedTerminalWorkspace when repo has no open PRs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bot-work-fs-'))
    dirs.push(root)
    const repoPath = join(root, 'repo-a')
    mkdirSync(repoPath)
    const worktreePaths = Array.from({ length: 5 }, (_, i) => {
      const wt = join(root, `wt-${i}`)
      mkdirSync(wt)
      return wt
    })
    const gonePath = join(root, 'wt-gone')
    let showCalls = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workspaceReader touches only linkStore and showManagedTerminalWorkspace.
    const runtime = {
      linkStore: () => ({
        getRepos: () => [{ id: 'repo-a', path: repoPath }],
        getGitHubCache: () => ({ pr: {}, issue: {} })
      }),
      showManagedTerminalWorkspace: async (): Promise<
        Pick<Worktree, 'displayName' | 'branch' | 'head' | 'linkedPR' | 'suppressedGitHubPR'>
      > => {
        showCalls += 1
        return {
          displayName: 'wt',
          branch: 'feat',
          head: 'sha-1',
          linkedPR: null,
          suppressedGitHubPR: null
        }
      }
    } as unknown as BotWorkRuntime

    const worktreeFor = (i: number) =>
      i % 10 === 0 ? `repo-a::${gonePath}` : `repo-a::${worktreePaths[i % worktreePaths.length]}`

    const activeRead = workspaceReader(runtime)
    fsAccessSpy.mockClear()
    const activeResults = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        activeRead(makeWorker(`d-${i}`, { state: 'completed', worktreeId: worktreeFor(i) }), {
          openPrOnly: true
        })
      )
    )
    expect(activeResults.filter((entry) => entry === 'gone')).toHaveLength(10)
    expect(showCalls).toBe(0)
    // Hardcoded exact bound: 1 repo path + 5 live worktrees + 1 gone worktree = 7 unique paths.
    expect(fsAccessSpy).toHaveBeenCalledTimes(7)

    // Close-guard reads skip filesystem existence probes entirely when the repo has no open PRs.
    const guardRead = workspaceReader(runtime)
    fsAccessSpy.mockClear()
    const guardResults = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        guardRead(makeWorker(`g-${i}`, { state: 'completed', worktreeId: worktreeFor(i) }), {
          openPrOnly: true,
          skipGoneCheck: true
        })
      )
    )
    expect(guardResults.every((entry) => entry === null)).toBe(true)
    expect(fsAccessSpy).toHaveBeenCalledTimes(0)
    expect(showCalls).toBe(0)

    // PR-only reads also short-circuit with zero filesystem probes when the repo has no cached PRs.
    const prOnlyEmptyRead = workspaceReader(runtime)
    fsAccessSpy.mockClear()
    const prOnlyEmptyResults = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        prOnlyEmptyRead(makeWorker(`p-${i}`, { state: 'completed', worktreeId: worktreeFor(i) }), {
          prOnly: true,
          skipGoneCheck: true
        })
      )
    )
    expect(prOnlyEmptyResults.every((entry) => entry === null)).toBe(true)
    expect(fsAccessSpy).toHaveBeenCalledTimes(0)
    expect(showCalls).toBe(0)

    const fullRead = workspaceReader(runtime)
    fsAccessSpy.mockClear()
    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        fullRead(makeWorker(`d-${i}`, { worktreeId: worktreeFor(i) }))
      )
    )
    expect(fsAccessSpy).toHaveBeenCalledTimes(7)
    expect(showCalls).toBe(5)
  })

  it('resolves prOnly local worktrees from .git/HEAD without calling showManagedTerminalWorkspace or poisoning full reads', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bot-work-pr-only-'))
    dirs.push(root)
    const mainRepo = join(root, 'repo-main')
    const mainGitDir = join(mainRepo, '.git')
    const linkedGitDir = join(mainGitDir, 'worktrees', 'wt-feat')
    const linkedWt = join(root, 'wt-feat')
    const detachedGitDir = join(mainGitDir, 'worktrees', 'wt-detached')
    const detachedWt = join(root, 'wt-detached')
    const aliasGitDir = join(mainGitDir, 'worktrees', 'wt-alias')
    const aliasWt = join(root, 'wt-alias')
    const otherRepo = join(root, 'repo-other')
    const otherGitDir = join(otherRepo, '.git')
    const otherWtGitDir = join(otherGitDir, 'worktrees', 'wt-other')
    const otherWt = join(root, 'wt-other')
    mkdirSync(join(mainGitDir, 'refs', 'heads'), { recursive: true })
    mkdirSync(linkedGitDir, { recursive: true })
    mkdirSync(detachedGitDir, { recursive: true })
    mkdirSync(aliasGitDir, { recursive: true })
    mkdirSync(otherWtGitDir, { recursive: true })
    mkdirSync(linkedWt, { recursive: true })
    mkdirSync(detachedWt, { recursive: true })
    mkdirSync(aliasWt, { recursive: true })
    mkdirSync(otherWt, { recursive: true })
    writeFileSync(join(mainGitDir, 'HEAD'), 'ref: refs/heads/main-pr\n')
    writeFileSync(join(mainGitDir, 'refs', 'heads', 'alias-pr'), 'ref: refs/heads/feat-pr\n')
    writeFileSync(join(linkedWt, '.git'), `gitdir: ${linkedGitDir}\r\n`)
    writeFileSync(join(linkedGitDir, 'commondir'), '../..\n')
    writeFileSync(join(linkedGitDir, 'HEAD'), 'ref: refs/heads/feat-pr\r\n')
    writeFileSync(join(detachedWt, '.git'), `gitdir: ${detachedGitDir}\n`)
    writeFileSync(join(detachedGitDir, 'commondir'), '../..\n')
    writeFileSync(join(detachedGitDir, 'HEAD'), '0123456789abcdef0123456789abcdef01234567\n')
    writeFileSync(join(aliasWt, '.git'), `gitdir: ${aliasGitDir}\n`)
    writeFileSync(join(aliasGitDir, 'commondir'), '../..\n')
    writeFileSync(join(aliasGitDir, 'HEAD'), 'ref: refs/heads/alias-pr\n')
    writeFileSync(join(otherGitDir, 'HEAD'), 'ref: refs/heads/main\n')
    writeFileSync(join(otherWt, '.git'), `gitdir: ${otherWtGitDir}\n`)
    writeFileSync(join(otherWtGitDir, 'commondir'), '../..\n')
    writeFileSync(join(otherWtGitDir, 'HEAD'), 'ref: refs/heads/feat-pr\n')

    const makePr = (number: number, state: 'open' | 'merged') => ({
      data: {
        number,
        title: `PR #${number}`,
        url: `https://github.com/acme/repo/pull/${number}`,
        state,
        checksStatus: 'success' as const,
        reviewDecision: 'approved' as const,
        headSha: `sha-${number}`,
        updatedAt: '2026-12-01T00:00:00Z',
        mergeable: 'MERGEABLE' as const
      },
      fetchedAt: 1_000
    })

    let showCalls = 0
    const metaById = new Map<
      string,
      { linkedPR: number | null; suppressedGitHubPR?: number | null }
    >([[`repo-main::${mainRepo}`, { linkedPR: null, suppressedGitHubPR: 99 }]])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workspaceReader touches only linkStore and showManagedTerminalWorkspace.
    const runtime = {
      linkStore: () => ({
        getRepos: () => [{ id: 'repo-main', path: mainRepo }],
        getGitHubCache: () => ({
          pr: {
            'repo-main::feat-pr': makePr(42, 'merged'),
            'repo-main::main-pr': makePr(99, 'open')
          },
          issue: {}
        }),
        peekWorktreeMetaForHost: (id: string) => metaById.get(id),
        getAllWorktreeMetaForHost: () => Object.fromEntries(metaById)
      }),
      showManagedTerminalWorkspace: async (): Promise<
        Pick<Worktree, 'displayName' | 'branch' | 'head' | 'linkedPR' | 'suppressedGitHubPR'>
      > => {
        showCalls += 1
        return {
          displayName: 'Full Display Name',
          branch: 'feat-pr',
          head: 'sha-full',
          linkedPR: null,
          suppressedGitHubPR: null
        }
      }
    } as unknown as BotWorkRuntime

    const reader = workspaceReader(runtime)
    fsAccessSpy.mockClear()

    // Linked worktree reads branch directly from .git -> gitdir/HEAD with zero showManagedTerminalWorkspace calls.
    const linked = await reader(makeWorker('w-linked', { worktreeId: `repo-main::${linkedWt}` }), {
      prOnly: true,
      skipGoneCheck: true
    })
    expect(linked).toMatchObject({
      branch: 'feat-pr',
      pullRequest: { number: 42, state: 'merged', headSha: 'sha-42' }
    })

    // Main worktree (.git directory) respects suppressedGitHubPR parity (including canonical path spelling drift).
    const suppressed = await reader(
      makeWorker('w-main', { worktreeId: `repo-main::${mainRepo}` }),
      { prOnly: true, skipGoneCheck: true }
    )
    expect(suppressed).toBeNull()
    const suppressedVariant = await reader(
      makeWorker('w-main-variant', { worktreeId: `repo-main::${mainRepo}/.` }),
      { prOnly: true, skipGoneCheck: true }
    )
    expect(suppressedVariant).toBeNull()

    // Detached HEAD returns null without invoking showManagedTerminalWorkspace.
    const detached = await reader(
      makeWorker('w-detached', { worktreeId: `repo-main::${detachedWt}` }),
      { prOnly: true, skipGoneCheck: true }
    )
    expect(detached).toBeNull()

    // Symbolic-ref chain resolves `refs/heads/alias-pr` -> `refs/heads/feat-pr`.
    const alias = await reader(makeWorker('w-alias', { worktreeId: `repo-main::${aliasWt}` }), {
      prOnly: true,
      skipGoneCheck: true
    })
    expect(alias).toMatchObject({
      branch: 'feat-pr',
      pullRequest: { number: 42, state: 'merged', headSha: 'sha-42' }
    })

    // Replacement checkout from another repository at an old worktree path never borrows repo-main's PR cache.
    const foreign = await reader(makeWorker('w-foreign', { worktreeId: `repo-main::${otherWt}` }), {
      prOnly: true,
      skipGoneCheck: true
    })
    expect(foreign).toBeNull()

    // Symlinked HEAD (`core.preferSymlinkRefs`) resolves its target branch on POSIX.
    if (process.platform !== 'win32') {
      const symlinkGitDir = join(mainGitDir, 'worktrees', 'wt-symlink-head')
      const symlinkWt = join(root, 'wt-symlink-head')
      mkdirSync(symlinkGitDir, { recursive: true })
      mkdirSync(symlinkWt, { recursive: true })
      writeFileSync(join(symlinkWt, '.git'), `gitdir: ${symlinkGitDir}\n`)
      writeFileSync(join(symlinkGitDir, 'commondir'), '../..\n')
      symlinkSync('refs/heads/feat-pr', join(symlinkGitDir, 'HEAD'))
      const symlinked = await reader(
        makeWorker('w-symlink-head', { worktreeId: `repo-main::${symlinkWt}` }),
        { prOnly: true, skipGoneCheck: true }
      )
      expect(symlinked).toMatchObject({
        branch: 'feat-pr',
        pullRequest: { number: 42, state: 'merged' }
      })
    }

    expect(showCalls).toBe(0)
    expect(fsAccessSpy).toHaveBeenCalledTimes(0)

    // A subsequent full read on the same reader instance must not receive the partial prOnly entry.
    const full = await reader(makeWorker('w-full', { worktreeId: `repo-main::${linkedWt}` }))
    expect(showCalls).toBe(1)
    expect(full).toMatchObject({
      name: 'Full Display Name',
      head: 'sha-full',
      pullRequest: { number: 42, state: 'merged' }
    })
  })

  it('skips remote and unneeded workspace probes in listActive with exact botActiveWorkSection parity', async () => {
    const { store, ops } = openCountedWorkerStore()
    const workerMap = new Map<string, BotWorkWorker>()
    let at = 1_000
    const addRow = async (dispatchId: string, overrides: Partial<BotWorkWorker> = {}) => {
      const worker = makeWorker(dispatchId, overrides)
      workerMap.set(dispatchId, worker)
      await store.makeCurrent(
        {
          botId: 'bot-1',
          address: { source: 'slack', externalId: `T1:C1:${dispatchId}` },
          taskId: `task-${dispatchId}`,
          dispatchId,
          host: worker.host
        },
        at++
      )
    }

    await addRow('local-live-1', { worktreeId: 'r::/live-1' })
    await addRow('local-live-2', { worktreeId: 'r::/live-2' })
    await addRow('local-gone', { worktreeId: 'r::/gone' })
    await addRow('local-done-pr', { state: 'completed', worktreeId: 'r::/done-pr' })
    for (let i = 0; i < 30; i += 1) {
      await addRow(`local-failed-${i}`, { state: 'failed', worktreeId: `r::/fail-${i}` })
    }
    for (let i = 0; i < 60; i += 1) {
      await addRow(`local-done-nopr-${i}`, { state: 'completed', worktreeId: null })
    }
    await addRow('remote-live-1', {
      host: 'env-remote',
      hostName: 'BuildBox',
      worktreeId: 'r::/r1'
    })
    await addRow('remote-live-2', {
      host: 'env-remote',
      hostName: 'BuildBox',
      state: 'unverifiable',
      worktreeId: 'r::/r2'
    })
    for (let i = 0; i < 48; i += 1) {
      await addRow(`remote-done-${i}`, {
        host: 'env-remote',
        hostName: 'BuildBox',
        state: 'completed',
        worktreeId: `r::/rd-${i}`
      })
    }

    let skippedProbes = 0
    const record = new BotWorkRecord({
      store: () => store,
      workers: async (ids) => new Map(ids.map((id) => [id, workerMap.get(id) ?? null])),
      workspaces: () => async (w) => {
        if (
          w.host !== 'local' ||
          w.state === 'failed' ||
          (w.state === 'completed' && !w.worktreeId)
        ) {
          skippedProbes += 1
          return makeWorkspace({ name: 'remote-wt' })
        }
        return w.dispatchId === 'local-gone'
          ? 'gone'
          : makeWorkspace(w.dispatchId === 'local-done-pr' ? { pullRequest: OPEN_PR } : {})
      },
      conversationTitle: () => 'Slack thread',
      turnAddress: async () => null
    })

    ops.length = 0
    const active = await record.listActive('bot-1')
    expect(skippedProbes).toBe(0)
    expect(ops).toEqual(['work.liveRows', 'work.closeBatch', 'work.isOpenBatch'])
    const full = await record.list('bot-1')
    expect(botActiveWorkSection([], active, { now: 10_000 })).toEqual(
      botActiveWorkSection([], full, { now: 10_000 })
    )
    expect(active.map((entry) => entry.dispatchId)).toEqual([
      'remote-live-2',
      'remote-live-1',
      'local-done-pr',
      'local-live-2',
      'local-live-1'
    ])
  })

  it('coalesces concurrent and slow readBotActiveWork calls onto one in-flight scan across cache expiry', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)

    const reader = createBotActiveWorkReader()
    let workerListCalls = 0
    let resolveWorkers: (() => void) | null = null
    const reads = {
      items: async () => ({ items: [], counts: {} }),
      views: async () => [],
      workers: () => {
        workerListCalls += 1
        return new Promise<[]>((resolve) => {
          resolveWorkers = () => resolve([])
        })
      }
    }

    const p1 = reader('bot-1', reads)
    await vi.advanceTimersByTimeAsync(2_000)
    const p2 = reader('bot-1', reads)
    await vi.advanceTimersByTimeAsync(16_000)
    const p3 = reader('bot-1', reads)
    await vi.advanceTimersByTimeAsync(20_000)
    const p4 = reader('bot-1', reads)
    expect(workerListCalls).toBe(1)

    resolveWorkers!()
    const [r1, r2, r3, r4] = await Promise.all([p1, p2, p3, p4])
    expect([r2, r3, r4]).toEqual([r1, r1, r1])

    await vi.advanceTimersByTimeAsync(10_000)
    await reader('bot-1', reads)
    expect(workerListCalls).toBe(1)

    await vi.advanceTimersByTimeAsync(6_000)
    const p5 = reader('bot-1', reads)
    await vi.advanceTimersByTimeAsync(0)
    expect(workerListCalls).toBe(2)
    resolveWorkers!()
    await p5

    await vi.advanceTimersByTimeAsync(16_000)
    await expect(
      reader('bot-1', {
        items: async () => ({ items: [], counts: {} }),
        views: async () => [],
        workers: async () => {
          throw new Error('store busy')
        }
      })
    ).rejects.toThrow('store busy')

    const retry = reader('bot-1', reads)
    await vi.advanceTimersByTimeAsync(0)
    expect(workerListCalls).toBe(3)
    resolveWorkers!()
    await retry
  })

  it('yields fast PR links in pullRequests without waiting for a slower workspace or host, and batches checkAll store RPCs', async () => {
    const { store, ops } = openCountedWorkerStore()
    const address = { source: 'slack' as const, externalId: 'T1:C1:fast-slow' }
    await store.makeCurrent(
      { botId: 'bot-1', address, taskId: 'task-fast', dispatchId: 'fast', host: 'local' },
      1_000
    )
    await store.makeCurrent(
      { botId: 'bot-1', address, taskId: 'task-slow', dispatchId: 'slow', host: 'local' },
      2_000
    )
    await store.makeCurrent(
      {
        botId: 'bot-1',
        address,
        taskId: 'task-remote-slow',
        dispatchId: 'remote-slow',
        host: 'env-remote'
      },
      3_000
    )

    vi.useFakeTimers()
    const slowResolvers: (() => void)[] = []
    const record = new BotWorkRecord({
      store: () => store,
      workers: async (ids) =>
        new Map(
          ids.map((id) => [
            id,
            makeWorker(id, {
              host: id === 'remote-slow' ? 'env-remote' : 'local',
              state: 'completed',
              worktreeId: `r::/${id}`
            })
          ])
        ),
      workspaces: () => (worker) =>
        worker.dispatchId === 'fast'
          ? Promise.resolve(makeWorkspace({ pullRequest: OPEN_PR }))
          : new Promise((resolve) => {
              slowResolvers.push(() => resolve(makeWorkspace()))
            }),
      conversationTitle: () => 'Slack thread',
      turnAddress: async () => null
    })

    ops.length = 0
    const prsPromise = record.pullRequests('bot-1', address, 3)
    await vi.advanceTimersByTimeAsync(1_600)
    const prs = await prsPromise
    expect(prs).toEqual([OPEN_PR])
    expect(ops).toEqual(['work.addressRows', 'work.isOpenBatch'])
    for (const resolveSlow of slowResolvers) {
      resolveSlow()
    }
    await vi.advanceTimersByTimeAsync(0)
  })

  it('does not treat a missing worktree as gone if the repo volume disappears mid-batch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bot-work-lost-vol-'))
    dirs.push(root)
    const repoPath = join(root, 'repo-vol')
    const presentWt = join(root, 'wt-present')
    const goneBefore = join(root, 'wt-gone-before')
    const missingWt = join(root, 'wt-missing')
    mkdirSync(repoPath)
    mkdirSync(presentWt)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workspaceReader touches only linkStore and showManagedTerminalWorkspace.
    const runtime = {
      linkStore: () => ({
        getRepos: () => [{ id: 'repo-vol', path: repoPath }],
        getGitHubCache: () => ({ pr: {}, issue: {} })
      }),
      showManagedTerminalWorkspace: async (): Promise<
        Pick<Worktree, 'displayName' | 'branch' | 'head' | 'linkedPR' | 'suppressedGitHubPR'>
      > => ({
        displayName: 'wt',
        branch: 'feat',
        head: 'sha-1',
        linkedPR: null,
        suppressedGitHubPR: null
      })
    } as unknown as BotWorkRuntime

    const read = workspaceReader(runtime)
    await expect(
      read(makeWorker('d-present', { worktreeId: `repo-vol::${presentWt}` }))
    ).resolves.not.toBe('gone')
    await expect(
      read(makeWorker('d-gone-before', { worktreeId: `repo-vol::${goneBefore}` }))
    ).resolves.toBe('gone')

    // Simulate the repo volume unmounting mid-batch before a second missing worktree is probed.
    rmSync(repoPath, { recursive: true, force: true })
    await expect(
      read(makeWorker('d-missing', { worktreeId: `repo-vol::${missingWt}` }))
    ).resolves.not.toBe('gone')
  })

  it('batch-reads server-owned remote workers in one SQL query without selecting tasks.result or last_report', async () => {
    const db = new OrchestrationDb(':memory:')
    disposables.push({ dispose: () => db.close() })
    db.db
      .prepare(
        `INSERT INTO remote_run_links (conversation_id, run_id, environment_id, peer_fingerprint, home_fingerprint, server_name, state)
         VALUES ('conv_1', 'run_legacy_local', 'env_srv', 'fp_peer', 'fp_home', 'Build Box', 'open')`
      )
      .run()
    const dispatchIds: string[] = []
    for (let i = 0; i < 5; i += 1) {
      const task = db.createTask({ runId: 'run_legacy_local', spec: `Remote task ${i}` })
      db.updateTaskStatus(
        task.id,
        'completed',
        JSON.stringify({ subject: `Remote ${i}`, body: 'r'.repeat(32_768) })
      )
      const dispatchId = `ctx_remote_${i}`
      db.db
        .prepare(
          `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state, agent, last_report)
           VALUES (?, 'conv_1', 'run_legacy_local', 'env_srv', ?, ?, ?, 'codex', ?)`
        )
        .run(
          dispatchId,
          task.id,
          i === 0 ? 'dispatched' : 'completed',
          i === 0 ? 'ready' : 'succeeded',
          'z'.repeat(32_768)
        )
      dispatchIds.push(dispatchId)
    }
    const remoteQueries: string[] = []
    const origPrepare = db.db.prepare.bind(db.db)
    const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('remote_dispatches') || sql.includes('FROM tasks')) {
        remoteQueries.push(sql)
      }
      return origPrepare(sql)
    })
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readServerOwnedWorkers touches only getOrchestrationDb and remote server lookup.
      const runtime = {
        getOrchestrationDb: () => db
      } as unknown as BotWorkRuntime
      const workers = await readServerOwnedWorkers(runtime, dispatchIds)
      expect(remoteQueries).toHaveLength(1)
      expect(remoteQueries[0]).not.toMatch(/\bresult\b|\blast_report\b|SELECT \*/)
      expect(workers.get('ctx_remote_0')).toMatchObject({ state: 'working', hostName: 'Build Box' })
      expect(workers.get('ctx_remote_1')).toMatchObject({
        state: 'completed',
        hostName: 'Build Box'
      })
    } finally {
      spy.mockRestore()
    }
  })
})
