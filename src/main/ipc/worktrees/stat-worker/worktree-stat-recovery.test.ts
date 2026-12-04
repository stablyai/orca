import type { Stats } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import type { WorktreeBasePollEvent } from '../creation/worktree-base-directory-poller'
import { startGitCommonPolling } from '../git/worktree-git-common-polling'
import { installWorktreeStatWorker, readWorktreeStats } from './worktree-stat-client'
import { createWorktreeStatDispatcher } from './worktree-stat-dispatcher'
import type { WorktreeStatMessage } from './worktree-stat-protocol'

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
    let restarted = false
    installWorktreeStatWorker(
      () => {
        if (worker.controls.spawned > 0) {
          dispatch = createWorktreeStatDispatcher()
        }
        return worker.factory()
      },
      () => {
        restarted = true
        held.resolve(directory)
      }
    )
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
      expect(restarted).toBe(true)
      expect(await readWorktreeStats({ type: 'directory', path: fixture })).toEqual({
        type: 'directory',
        exists: true
      })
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
