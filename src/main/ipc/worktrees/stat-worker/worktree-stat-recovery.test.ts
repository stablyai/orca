import type { Stats } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { UtilityWorkerHostPausedError } from '../../../utility-worker-host/utility-worker-host-protocol'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import type { WorktreeBasePollEvent } from '../creation/worktree-base-directory-poller'
import { startGitCommonPolling } from '../git/worktree-git-common-polling'
import {
  installWorktreeStatWorker,
  readWorktreeStats,
  resetWorktreeStatFallback
} from './worktree-stat-client'
import { createWorktreeStatDispatcher } from './worktree-stat-dispatcher'
import type { WorktreeStatMessage } from './worktree-stat-protocol'
import { WorktreeStatQueries } from './worktree-stat-queries'

afterEach(() => {
  installWorktreeStatWorker()
})

const delayedStats = vi.hoisted(() => new Map<string, () => Promise<Stats>>())
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    stat: (path: string) => delayedStats.get(path)?.() ?? actual.stat(path)
  }
})

it.each(['exit', 'lost reply'])(
  'invalidates the old Git baseline after worker %s',
  async (failure) => {
    const commonDirPath = await mkdtemp(join(tmpdir(), 'orca-worktree-stat-'))
    const head = join(commonDirPath, 'worktrees', 'linked', 'HEAD')
    await mkdir(join(commonDirPath, 'worktrees', 'linked'), { recursive: true })
    await writeFile(head, 'ref: refs/heads/before\n')
    let dispatch = createWorktreeStatDispatcher()
    let loseReply = false
    const missedReply = Promise.withResolvers<void>()
    const worker = inProcessWorker(async (message: WorktreeStatMessage) => {
      const reply = await dispatch(message)
      if (loseReply && message.type === 'git-common') {
        loseReply = false
        missedReply.resolve()
        return new Promise(() => {})
      }
      return reply ?? new Promise(() => {})
    })
    installWorktreeStatWorker(() => {
      dispatch = createWorktreeStatDispatcher()
      return worker.factory()
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const changes = Promise.withResolvers<WorktreeBasePollEvent[]>()
    const polling = await startGitCommonPolling(
      commonDirPath,
      changes.resolve,
      2_000,
      {
        isWindowVisible: () => true,
        onWindowBecameVisible: () => () => {}
      },
      undefined,
      false
    )
    try {
      await writeFile(head, 'ref: refs/heads/after-worker-failure\n')
      await writeFile(join(commonDirPath, 'worktrees', 'linked', 'locked'), 'test\n')
      if (failure === 'exit') {
        worker.controls.crashesOn = (message) => {
          if (message.type !== 'git-common') {
            return false
          }
          worker.controls.crashesOn = () => false
          return true
        }
      } else {
        loseReply = true
      }
      await vi.advanceTimersByTimeAsync(2_000)
      if (failure === 'lost reply') {
        await missedReply.promise
        await vi.advanceTimersByTimeAsync(30_000)
      }
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await changes.promise).toEqual([
        { type: 'update', path: join(commonDirPath, 'worktrees') }
      ])
      expect(worker.controls.spawned).toBe(failure === 'exit' ? 2 : 1)
    } finally {
      await polling.unsubscribe()
      vi.useRealTimers()
      await rm(commonDirPath, { recursive: true, force: true })
    }
  }
)

it('returns healthy folder markers while a different mount stalls', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'orca-folder-stat-'))
  const available = join(fixture, 'available')
  const stalled = join(fixture, 'stalled')
  const availableMarker = join(available, '.git')
  const stalledMarker = join(stalled, '.git')
  await mkdir(availableMarker, { recursive: true })
  const healthyMarker = await stat(availableMarker)
  delayedStats.set(availableMarker, async () => healthyMarker)
  const blocked = Promise.withResolvers<Stats>()
  const entered = Promise.withResolvers<void>()
  delayedStats.set(stalledMarker, () => {
    entered.resolve()
    return blocked.promise
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const dispatch = createWorktreeStatDispatcher()
    const reply = dispatch({ type: 'folder-markers', id: 1, paths: [stalled, available] })
    await entered.promise
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await reply).toEqual({
      id: 1,
      ok: true,
      result: {
        type: 'folder-markers',
        signatures: [[1, `${healthyMarker.mtimeMs}:${healthyMarker.ctimeMs}:${healthyMarker.ino}`]]
      }
    })
  } finally {
    blocked.resolve(healthyMarker)
    delayedStats.delete(availableMarker)
    delayedStats.delete(stalledMarker)
    vi.useRealTimers()
    await rm(fixture, { recursive: true, force: true })
  }
})

it('keeps a slow read that the worker confirms is still active', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'orca-slow-stat-'))
  const directory = await stat(fixture)
  const entered = Promise.withResolvers<void>()
  const blocked = Promise.withResolvers<Stats>()
  delayedStats.set(fixture, () => {
    entered.resolve()
    return blocked.promise
  })
  const worker = inProcessWorker(createWorktreeStatDispatcher())
  installWorktreeStatWorker(worker.factory)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const result = readWorktreeStats({ type: 'directory', path: fixture })
    await entered.promise
    await vi.advanceTimersByTimeAsync(35_000)
    blocked.resolve(directory)
    expect(await result).toEqual({ type: 'directory', exists: true })
  } finally {
    blocked.resolve(directory)
    delayedStats.delete(fixture)
    vi.useRealTimers()
    await rm(fixture, { recursive: true, force: true })
  }
})

it('bounds watcher setup and releases cancelled reads waiting behind a stalled checkout', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'orca-stat-start-'))
  const worktrees = join(fixture, 'worktrees')
  await mkdir(worktrees)
  const directory = await stat(worktrees)
  const entered = Promise.withResolvers<void>()
  const blocked = Promise.withResolvers<Stats>()
  delayedStats.set(worktrees, () => {
    entered.resolve()
    return blocked.promise
  })
  const dispatch = createWorktreeStatDispatcher()
  const worker = inProcessWorker(async (message: WorktreeStatMessage) => {
    return (await dispatch(message)) ?? new Promise(() => {})
  })
  installWorktreeStatWorker(worker.factory)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const setup = startGitCommonPolling(fixture, () => {}, 2_000, {
      isWindowVisible: () => true,
      onWindowBecameVisible: () => () => {}
    })
    await entered.promise
    await vi.advanceTimersByTimeAsync(5_000)
    const poll = await setup
    await poll.unsubscribe()

    for (let id = 100; id < 120; id++) {
      const read = dispatch({
        type: 'git-common',
        id,
        owner: id,
        commonDirPath: fixture,
        forceFullScan: true,
        includePrimary: false,
        reconcile: false,
        statusRefPaths: []
      })
      await dispatch({ type: 'cancel', id })
      expect(await read).toMatchObject({ id, ok: false })
    }
    expect(await dispatch({ type: 'directory', id: 120, path: fixture })).toMatchObject({
      id: 120,
      ok: true,
      result: { type: 'directory', exists: true }
    })
  } finally {
    blocked.resolve(directory)
    delayedStats.delete(worktrees)
    vi.useRealTimers()
    await rm(fixture, { recursive: true, force: true })
  }
})

it.each(['scopes', 'markers'])(
  'restarts a saturated worker and reads a healthy path (%s)',
  async (kind) => {
    const fixture = await mkdtemp(join(tmpdir(), 'orca-stat-capacity-'))
    const directory = await stat(fixture)
    const held = Promise.withResolvers<Stats>()
    const started = Promise.withResolvers<void>()
    const paths = Array.from({ length: 17 }, (_, index) => join(fixture, String(index)))
    for (const path of paths) {
      delayedStats.set(kind === 'scopes' ? path : join(path, '.git'), () => {
        started.resolve()
        return held.promise
      })
    }
    const first = createWorktreeStatDispatcher()
    let dispatch = first
    const worker = inProcessWorker((message: WorktreeStatMessage) => dispatch(message))
    installWorktreeStatWorker(() => {
      if (worker.controls.spawned > 0) {
        held.resolve(directory)
        dispatch = createWorktreeStatDispatcher()
      }
      return worker.factory()
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      if (kind === 'scopes') {
        paths.slice(0, 16).forEach((path, index) => {
          void first({ type: 'directory', path, id: 100 + index })
        })
      }
      const rejected = expect(
        readWorktreeStats(
          kind === 'scopes'
            ? { type: 'directory', path: fixture }
            : { type: 'folder-markers', paths }
        )
      ).rejects.toThrow('capacity exhausted')
      await started.promise
      await vi.advanceTimersByTimeAsync(80_000)
      await rejected
      expect(await readWorktreeStats({ type: 'directory', path: fixture })).toEqual({
        type: 'directory',
        exists: true
      })
      expect(worker.controls.spawned).toBe(2)
    } finally {
      held.resolve(directory)
      delayedStats.clear()
      vi.useRealTimers()
      await rm(fixture, { recursive: true, force: true })
    }
  }
)

it('enforces the setup deadline before a local native stat can complete', async () => {
  vi.resetModules()
  const { readWorktreeStats: localRead } = await import('./worktree-stat-client')
  const fixture = await mkdtemp(join(tmpdir(), 'orca-local-stat-'))
  const directory = await stat(fixture)
  const entered = Promise.withResolvers<void>()
  const held = Promise.withResolvers<Stats>()
  delayedStats.set(fixture, () => {
    entered.resolve()
    return held.promise
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const rejected = expect(
      localRead({ type: 'directory', path: fixture }, undefined, true)
    ).rejects.toThrow()
    await entered.promise
    await vi.advanceTimersByTimeAsync(5_000)
    await rejected
  } finally {
    held.resolve(directory)
    delayedStats.delete(fixture)
    vi.useRealTimers()
    await rm(fixture, { recursive: true, force: true })
  }
})

it('falls back to main thread when the heavy host is paused and resumes on recovery', async () => {
  const commonDirPath = await mkdtemp(join(tmpdir(), 'orca-paused-stat-'))
  await mkdir(join(commonDirPath, 'worktrees', 'linked'), { recursive: true })
  let paused = true
  const dispatch = createWorktreeStatDispatcher()
  const worker = inProcessWorker(async (message: WorktreeStatMessage) => {
    return (await dispatch(message)) ?? new Promise(() => {})
  })
  installWorktreeStatWorker(() => {
    if (paused) {
      throw new UtilityWorkerHostPausedError('Paused after repeated crashes')
    }
    return worker.factory()
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let onBatch = Promise.withResolvers<WorktreeBasePollEvent[]>()
  const polling = await startGitCommonPolling(
    commonDirPath,
    (next) => onBatch.resolve(next),
    2_000,
    { isWindowVisible: () => true, onWindowBecameVisible: () => () => {} },
    undefined,
    false
  )
  try {
    const added = join(commonDirPath, 'worktrees', 'added-during-pause')
    await mkdir(added)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await onBatch.promise).toContainEqual({ type: 'create', path: added })
    expect(worker.controls.spawned).toBe(0)

    onBatch = Promise.withResolvers<WorktreeBasePollEvent[]>()
    paused = false
    resetWorktreeStatFallback()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await onBatch.promise).toContainEqual({
      type: 'update',
      path: join(commonDirPath, 'worktrees')
    })
    expect(worker.controls.spawned).toBe(1)
  } finally {
    await polling.unsubscribe()
    vi.useRealTimers()
    await rm(commonDirPath, { recursive: true, force: true })
  }
})

it('enters main-thread fallback after repeated worker crashes until reset', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'orca-degraded-stat-'))
  const worker = inProcessWorker(createWorktreeStatDispatcher())
  worker.controls.crashesOn = () => true
  installWorktreeStatWorker(worker.factory)
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(readWorktreeStats({ type: 'directory', path: fixture })).rejects.toThrow()
    }
    expect(worker.controls.spawned).toBe(3)
    expect(await readWorktreeStats({ type: 'directory', path: fixture })).toEqual({
      type: 'directory',
      exists: true
    })
    expect(worker.controls.spawned).toBe(3)

    worker.controls.crashesOn = () => false
    resetWorktreeStatFallback()
    expect(await readWorktreeStats({ type: 'directory', path: fixture })).toEqual({
      type: 'directory',
      exists: true
    })
    expect(worker.controls.spawned).toBe(4)
  } finally {
    await rm(fixture, { recursive: true, force: true })
  }
})

it('drops a late in-flight fallback checkpoint that finishes after worker recovery', async () => {
  const repoA = await mkdtemp(join(tmpdir(), 'orca-late-fallback-a-'))
  const repoB = await mkdtemp(join(tmpdir(), 'orca-late-fallback-b-'))
  const worktreesA = join(repoA, 'worktrees')
  await mkdir(worktreesA)
  const statA = await stat(worktreesA)
  const entered = Promise.withResolvers<void>()
  const held = Promise.withResolvers<Stats>()
  delayedStats.set(worktreesA, () => {
    entered.resolve()
    return held.promise
  })
  let paused = true
  const dispatch = createWorktreeStatDispatcher()
  const worker = inProcessWorker(async (msg: WorktreeStatMessage) => {
    return (await dispatch(msg)) ?? new Promise(() => {})
  })
  installWorktreeStatWorker(() => {
    if (paused) {
      throw new UtilityWorkerHostPausedError('Paused')
    }
    return worker.factory()
  })
  try {
    const queryA = {
      type: 'git-common' as const,
      owner: 701,
      commonDirPath: repoA,
      includePrimary: false,
      forceFullScan: false,
      reconcile: false,
      statusRefPaths: []
    }
    const slowA = readWorktreeStats(queryA)
    await entered.promise

    // Heavy host recovers and Repo B succeeds on the worker while Repo A's fallback read is still in flight.
    paused = false
    resetWorktreeStatFallback()
    expect(await readWorktreeStats({ type: 'directory', path: repoB })).toEqual({
      type: 'directory',
      exists: true
    })

    // Repo A's in-flight fallback read completes; its checkpoint must be discarded immediately.
    delayedStats.delete(worktreesA)
    held.resolve(statA)
    const lateResult = await slowA
    expect(lateResult.type).toBe('git-common')

    // On a subsequent fallback read, Repo A must see reset: true (no stale checkpoint retained).
    paused = true
    installWorktreeStatWorker(() => {
      throw new UtilityWorkerHostPausedError('Paused again')
    })
    const after = await readWorktreeStats({
      ...queryA,
      previous: lateResult.type === 'git-common' ? lateResult.revision : undefined
    })
    expect(after).toMatchObject({ type: 'git-common', reset: true })
  } finally {
    held.resolve(statA)
    delayedStats.delete(worktreesA)
    await Promise.all([
      rm(repoA, { recursive: true, force: true }),
      rm(repoB, { recursive: true, force: true })
    ])
  }
})

it('falls back queued reads after the 3rd crash without spawning a 4th worker', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'orca-queued-degrade-'))
  const crashPath = join(fixture, 'crash3')
  const worker = inProcessWorker((_msg: WorktreeStatMessage) => new Promise(() => {}))
  worker.controls.crashesOn = () => true
  installWorktreeStatWorker(worker.factory)
  try {
    await expect(readWorktreeStats({ type: 'directory', path: fixture })).rejects.toThrow()
    await expect(readWorktreeStats({ type: 'directory', path: fixture })).rejects.toThrow()
    expect(worker.controls.spawned).toBe(2)

    // Hold slots 1-7, crash worker #3 on slot 8, and queue reads 9-10 before crash #3 resolves.
    worker.controls.crashesOn = (msg) => msg.type === 'directory' && msg.path === crashPath
    const active = [
      ...Array.from({ length: 7 }, () =>
        readWorktreeStats({ type: 'directory', path: fixture }).catch(() => 'failed')
      ),
      readWorktreeStats({ type: 'directory', path: crashPath }).catch(() => 'failed')
    ]
    const queued = [
      readWorktreeStats({ type: 'directory', path: fixture }),
      readWorktreeStats({ type: 'directory', path: fixture })
    ]
    await Promise.all(active)
    expect(await Promise.all(queued)).toEqual([
      { type: 'directory', exists: true },
      { type: 'directory', exists: true }
    ])
    expect(worker.controls.spawned).toBe(3)
  } finally {
    await rm(fixture, { recursive: true, force: true })
  }
})

it('evicts removed pending folder markers so healthy folders keep detecting Git upgrades', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'orca-removed-markers-'))
  const healthy = join(fixture, 'healthy')
  await mkdir(join(healthy, '.git'), { recursive: true })
  const held = Promise.withResolvers<Stats>()
  const releaseOne = Promise.withResolvers<Stats>()
  const stalePaths = Array.from({ length: 16 }, (_, index) => join(fixture, `stale-${index}`))
  stalePaths.forEach((path, index) => {
    delayedStats.set(join(path, '.git'), () => (index === 2 ? releaseOne.promise : held.promise))
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const first = readWorktreeStats({ type: 'folder-markers', paths: stalePaths })
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(first).resolves.toEqual({ type: 'folder-markers', signatures: [] })

    const secondPromise = readWorktreeStats({ type: 'folder-markers', paths: [healthy] })
    releaseOne.resolve(await stat(fixture))
    const second = await secondPromise
    expect(second.type).toBe('folder-markers')
    if (second.type === 'folder-markers') {
      expect(second.signatures).toHaveLength(1)
      expect(second.signatures[0]![0]).toBe(0)
    }
  } finally {
    releaseOne.resolve(await stat(fixture))
    held.resolve(await stat(fixture))
    delayedStats.clear()
    await rm(fixture, { recursive: true, force: true })
  }
})

it('drops a late folder marker signature when local fallback state is cleared', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'orca-folder-stat-'))
  const marker = join(fixture, '.git')
  await mkdir(marker)
  const stale = await stat(marker)
  await utimes(marker, new Date(0), new Date(0))
  const current = await stat(marker)
  const late = Promise.withResolvers<Stats>()
  delayedStats.set(marker, () => late.promise)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const queries = new WorktreeStatQueries()
    const query = { type: 'folder-markers' as const, paths: [fixture] }
    const first = queries.run(query, 1)
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(first).resolves.toEqual({ type: 'folder-markers', signatures: [] })
    late.resolve(stale)
    await vi.advanceTimersByTimeAsync(0)
    delayedStats.delete(marker)

    queries.clear()

    await expect(queries.run(query, 2)).resolves.toEqual({
      type: 'folder-markers',
      signatures: [[0, `${current.mtimeMs}:${current.ctimeMs}:${current.ino}`]]
    })
  } finally {
    delayedStats.clear()
    vi.useRealTimers()
    await rm(fixture, { recursive: true, force: true })
  }
})
