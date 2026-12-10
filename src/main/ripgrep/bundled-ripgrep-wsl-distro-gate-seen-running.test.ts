// STA-25873: Quick Open and search on a running WSL project must not wait on a fresh
// `wsl --list --running` after an idle gap, while a stopped distro is still never touched (E9).
// A live WSL watcher in the distro reports in every ~2 s; that output is the running proof.
import { EventEmitter } from 'node:events'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroCatalog from '../wsl/discovery/distro-catalog'

type FakeChild = EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; pid: number }
type Fake = { distro: string; listed: string[]; list: () => void; child: FakeChild | null }
const fake = vi.hoisted((): Fake => ({
  distro: '',
  listed: [],
  // Each call is one wsl.exe running-list subprocess.
  list: vi.fn(),
  child: null
}))

// Only wsl.exe is faked: the running-list cache, lease, stop notes and the gate are real.
vi.mock('../wsl/discovery/distro-catalog', async (importOriginal) => {
  const { resolveRunningWslDistros } = await import('../wsl/discovery/wsl-running-distro-cache')
  return {
    ...(await importOriginal<typeof DistroCatalog>()),
    listRunningWslDistrosAsync: (
      options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
    ) =>
      resolveRunningWslDistros(async () => {
        fake.list()
        return [...fake.listed]
      }, options)
  }
})
vi.mock('../ipc/worktrees/local-worktree-runtime-options', () => ({
  getLocalGitOptionsForRegisteredWorktree: () => ({ wslDistro: fake.distro })
}))
vi.mock('../ipc/filesystem/watchers/wsl-watcher-spawn', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnWslWatcherProcess: () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
      pid: 4242,
      kill: () => true
    })
    fake.child = child
    return child
  }
}))

import { assertBundledRipgrepRootDistroRunning } from './bundled-ripgrep-wsl-distro-gate'
import { createWslWatcher } from '../ipc/filesystem/watchers/filesystem-watcher-wsl'
import { noteWslDistroMayHaveStopped } from '../wsl/discovery/wsl-background-distro-gate'
import {
  blockedWslDistroForPath,
  WSL_UNC_RUNNING_LEASE_MS
} from '../wsl/filesystem/wsl-path-blocked-distro'
import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  WslBridgeOfflineError
} from '../wsl/host-lifecycle/wsl-bridge-offline'
import { WslDistroStoppedError } from '../wsl/filesystem/wsl-unc-access-gate'
import { resetWslDistroSeenRunningForTests } from '../wsl/discovery/wsl-distro-seen-running'

// The gate's stop notes and running list are module-wide: each test asks about its own distro.
let distroId = 0
let ROOT = ''
let OTHER_WORKTREE = ''
const platform = process.platform
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: project options are mocked, so the gate reads no store field.
const store = {} as never

const emitFrame = (child = fake.child!): void => {
  child.stdout.emit('data', Buffer.from('\0\x1e\0\0\x1f\0'))
}

async function startWatcher(
  root = ROOT
): Promise<{ dispose: () => Promise<void>; child: FakeChild }> {
  const watched = createWslWatcher(root, root, {
    ignoreDirs: [],
    scheduleBatchFlush: () => {},
    watchedRoots: new Map(),
    // As the real install does: the watcher dying is a possible stop of its distro.
    onUnexpectedStop: (_root, distro) => noteWslDistroMayHaveStopped(distro)
  })
  const child = fake.child!
  emitFrame(child)
  const { subscription } = await watched
  // The kill lands; the child's close may come later (up to the exit timeout).
  return { dispose: () => subscription.unsubscribe().catch(() => {}), child }
}

/** Idle for `ms` while the watcher keeps polling (one frame per 2 s). */
async function idleWithWatcher(ms: number, child = fake.child!): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += 2_000) {
    await vi.advanceTimersByTimeAsync(2_000)
    emitFrame(child)
  }
}

// One fake clock for the file, so it only moves forward: a list cached by an earlier test is old.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance', 'Date'] })
})

afterAll(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  fake.distro = `Watched${++distroId}`
  ROOT = `\\\\wsl.localhost\\${fake.distro}\\home\\me\\repo`
  OTHER_WORKTREE = `\\\\wsl.localhost\\${fake.distro}\\home\\me\\other`
  fake.listed = [fake.distro]
  vi.mocked(fake.list).mockClear()
  resetWslDistroSeenRunningForTests()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  resetWslBridgeOfflineForTests()
})

describe('rg gate on a WSL project whose distro has a live watcher', () => {
  it('lets Quick Open and search through after a 30 s idle without a running-list subprocess', async () => {
    await startWatcher()
    await idleWithWatcher(30_000)

    await assertBundledRipgrepRootDistroRunning(ROOT, store)
    // Any project in the same distro: the watcher proves the distro, not one root.
    await assertBundledRipgrepRootDistroRunning(OTHER_WORKTREE, store)
    expect(vi.mocked(fake.list)).not.toHaveBeenCalled()
  })

  it('lists again once the watcher goes quiet for a lease, like a list answer would expire', async () => {
    await startWatcher()
    await vi.advanceTimersByTimeAsync(WSL_UNC_RUNNING_LEASE_MS + 1_000)

    await assertBundledRipgrepRootDistroRunning(ROOT, store)
    expect(vi.mocked(fake.list)).toHaveBeenCalledTimes(1)
  })

  it('never searches a distro that stopped: the watcher dying voids its output', async () => {
    await startWatcher()
    await idleWithWatcher(4_000)
    // `wsl --terminate`: the watcher child exits, and the distro is no longer listed.
    fake.child!.emit('close', 1, null)
    fake.listed = []

    const search = assertBundledRipgrepRootDistroRunning(ROOT, store)
    const refused = expect(search).rejects.toBeInstanceOf(WslDistroStoppedError)
    await vi.advanceTimersByTimeAsync(10_000)
    await refused
    expect(vi.mocked(fake.list)).toHaveBeenCalled()
  })

  it('still refuses an offline bridge project, asking WSL nothing', async () => {
    await startWatcher()
    await idleWithWatcher(4_000)
    setWslBridgeOfflineProjectRoots(() => [ROOT])
    noteWslBridgeOffline(true)

    await expect(assertBundledRipgrepRootDistroRunning(ROOT, store)).rejects.toBeInstanceOf(
      WslBridgeOfflineError
    )
    expect(vi.mocked(fake.list)).not.toHaveBeenCalled()
  })

  it('stops trusting a disposed watcher at once: WSL may idle-stop the distro it no longer holds', async () => {
    const watcher = await startWatcher()
    await idleWithWatcher(4_000)
    // The workspace closes; nothing signals a stop. WSL idle-stops the distro a few seconds later.
    const disposing = watcher.dispose()
    fake.listed = []
    await vi.advanceTimersByTimeAsync(10_000)

    const search = assertBundledRipgrepRootDistroRunning(ROOT, store)
    const refused = expect(search).rejects.toBeInstanceOf(WslDistroStoppedError)
    await vi.advanceTimersByTimeAsync(10_000)
    await refused
    expect(vi.mocked(fake.list)).toHaveBeenCalled()
    watcher.child.emit('close', 0, null)
    await disposing
  })

  it('keeps trusting the distro while another watcher in it still runs', async () => {
    const closing = await startWatcher()
    const staying = await startWatcher(OTHER_WORKTREE)
    await idleWithWatcher(4_000, staying.child)
    const disposing = closing.dispose()

    await assertBundledRipgrepRootDistroRunning(ROOT, store)
    expect(vi.mocked(fake.list)).not.toHaveBeenCalled()
    closing.child.emit('close', 0, null)
    await disposing
  })

  it('answers a fresh read from the list, not from the watcher reporting in', async () => {
    await startWatcher()
    await idleWithWatcher(4_000)
    // Only the list can say "stopped" here: the watcher's frames say running. A list call leaked
    // from another test can't satisfy this, since the answer itself must come from a list.
    fake.listed = []

    expect(await blockedWslDistroForPath(ROOT, null, { fresh: true })).toEqual({
      distro: fake.distro,
      state: 'stopped'
    })
  })
})
