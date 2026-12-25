import type * as FsPromises from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WorktreeBasePollEvent } from '../creation/worktree-base-directory-poller'
import { createGitCommonWatchReconciliation } from './worktree-git-common-watch-reconciliation'
import { startGitCommonPolling } from './worktree-git-common-polling'
import {
  notifyWorktreeActivity,
  onRepoActivity
} from '../../../workspaces/catalog/worktree-activity-signal'
import { UtilityWorkerHostPausedError } from '../../../utility-worker-host/utility-worker-host-protocol'
import { createWorktreeStatDispatcher } from '../stat-worker/worktree-stat-dispatcher'
import { installWorktreeStatWorker } from '../stat-worker/worktree-stat-client'

// Perf contract (#48030): the watcher backstop stat'ed every worktree's git metadata every 30 s while the window was
// visible (~200 stats/s at 1,900 worktrees) even though the native watcher already reports changes.

type Node = { dir: boolean; mtimeMs: number; ino: number }
type FsState = {
  nodes: Map<string, Node>
  stats: number
  clock: number
  ino: number
  stall: Promise<void> | null
  latencyMs: number
}
const fs = vi.hoisted((): FsState => ({
  nodes: new Map(),
  stats: 0,
  clock: 1,
  ino: 1,
  stall: null,
  latencyMs: 0
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const missing = (path: string): Error =>
    Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
  const stat = async (path: string) => {
    await fs.stall
    if (fs.latencyMs > 0) {
      // ast-grep-ignore: test-no-real-time-wait -- runs under vi.useFakeTimers; simulates stat latency in fake time
      await new Promise((resolve) => setTimeout(resolve, fs.latencyMs))
    }
    fs.stats += 1
    const node = fs.nodes.get(String(path))
    if (!node) {
      throw missing(String(path))
    }
    return {
      mtimeMs: node.mtimeMs,
      ctimeMs: node.mtimeMs,
      ino: node.ino,
      size: 1,
      isFile: () => !node.dir,
      isDirectory: () => node.dir
    }
  }
  const readdir = async (path: string) => {
    if (!fs.nodes.get(String(path))?.dir) {
      throw missing(String(path))
    }
    return [...fs.nodes.keys()]
      .filter((child) => dirname(child) === String(path))
      .map((child) => ({ name: basename(child), isDirectory: () => fs.nodes.get(child)!.dir }))
  }
  return { ...actual, stat, readdir }
})

const COMMON = join('/', 'repo', '.git')
const WORKTREES = join(COMMON, 'worktrees')
const FLEET = 1_900
const POLL_INTERVAL_MS = 2_000

function put(path: string, dir: boolean): void {
  fs.nodes.set(path, { dir, mtimeMs: fs.clock++, ino: fs.ino++ })
  const parent = fs.nodes.get(dirname(path))
  if (parent) {
    parent.mtimeMs = fs.clock++
  }
}

function addWorktreeEntry(name: string): string {
  const entry = join(WORKTREES, name)
  put(entry, true)
  for (const file of ['HEAD', 'gitdir', 'index']) {
    put(join(entry, file), false)
  }
  put(join(entry, 'logs'), true)
  put(join(entry, 'logs', 'HEAD'), false)
  return entry
}

function removeWorktreeEntry(entry: string): void {
  for (const path of fs.nodes.keys()) {
    if (path === entry || path.startsWith(`${entry}/`) || path.startsWith(`${entry}\\`)) {
      fs.nodes.delete(path)
    }
  }
  fs.nodes.get(WORKTREES)!.mtimeMs = fs.clock++
}

let focus: (() => void) | null = null
let reveal: (() => void) | null = null
let onHidden: (() => void) | null = null
function hide(): void {
  visible = false
  onHidden?.()
}
let visible = true
let events: WorktreeBasePollEvent[] = []
let repoIds = ['repo']
// The activity registry is module-global, so a test that throws must not leave its owner registered.
const started: ReturnType<typeof createGitCommonWatchReconciliation>[] = []

async function startReconciliation(): Promise<
  ReturnType<typeof createGitCommonWatchReconciliation>
> {
  const reconciliation = createGitCommonWatchReconciliation({
    commonDirPath: COMMON,
    pollIntervalMs: POLL_INTERVAL_MS,
    visibility: {
      isWindowVisible: () => visible,
      onWindowBecameVisible: () => () => {},
      onWindowHidden: (listener) => {
        onHidden = listener
        return () => {
          onHidden = null
        }
      },
      onWindowFocused: (listener) => {
        focus = listener
        return () => {
          focus = null
        }
      }
    },
    canStart: () => true,
    shouldKeep: () => true,
    onRootReplacement: () => {},
    onEvents: (next) => events.push(...next),
    subscribeRepoActivity: onRepoActivity,
    getRepoIds: () => repoIds
  })
  started.push(reconciliation)
  await reconciliation.ensureStarted()
  reveal = () => {
    visible = true
    reconciliation.notifyWindowBecameVisible()
  }
  return reconciliation
}

beforeEach(() => {
  vi.useFakeTimers()
  fs.nodes.clear()
  fs.stats = 0
  fs.stall = null
  fs.latencyMs = 0
  events = []
  repoIds = ['repo']
  visible = true
  put(join('/', 'repo'), true)
  put(COMMON, true)
  put(WORKTREES, true)
  for (let index = 0; index < FLEET; index += 1) {
    addWorktreeEntry(`w${index}`)
  }
})

afterEach(async () => {
  await Promise.all(started.splice(0).map((reconciliation) => reconciliation.unsubscribe()))
  installWorktreeStatWorker()
  vi.useRealTimers()
})

it.each([190, FLEET])(
  'sends only the revision and changes for %s worktree entries',
  async (size) => {
    for (let index = size; index < FLEET; index++) {
      removeWorktreeEntry(join(WORKTREES, `w${index}`))
    }
    const dispatch = createWorktreeStatDispatcher()
    const query = {
      type: 'git-common' as const,
      owner: 1,
      commonDirPath: COMMON,
      includePrimary: false,
      forceFullScan: true,
      reconcile: true,
      statusRefPaths: []
    }
    await dispatch({ ...query, id: 1 })
    const response = (await dispatch({ ...query, id: 2, previous: 1 }))!
    expect(response).toMatchObject({ ok: true, result: { revision: 2, reset: false, events: [] } })
    expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThan(300)

    const head = join(WORKTREES, 'w0', 'HEAD')
    put(head, false)
    const changed = await dispatch({ ...query, id: 3, previous: 2 })
    expect(changed).toMatchObject({
      ok: true,
      result: { events: [{ type: 'update', path: head }] }
    })
    expect(Buffer.byteLength(JSON.stringify(changed))).toBeLessThan(400)
  }
)

it('leaves the fleet alone between five-minute sweeps while the watcher is primary', async () => {
  const { unsubscribe: stop } = await startReconciliation()
  fs.stats = 0
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  // Two sliced 5-minute sweeps: 7 stats per entry plus 1 worktrees-dir stat per 256-entry slice.
  expect(fs.stats).toBeLessThanOrEqual(2 * (FLEET * 7 + Math.ceil(FLEET / 256)))
  await stop()
})

it('still converges on worktrees added or removed outside Orca with no watcher event', async () => {
  const { unsubscribe: stop } = await startReconciliation()
  await vi.advanceTimersByTimeAsync(30_000)
  const added = addWorktreeEntry('outside-add')
  focus?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(events).toContainEqual({ type: 'create', path: added })

  const removed = join(WORKTREES, 'w7')
  removeWorktreeEntry(removed)
  // A second focus inside 30 s is throttled; the five-minute backstop still finds the removal.
  focus?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(events.some((event) => event.path === removed)).toBe(false)
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(events).toContainEqual({ type: 'delete', path: removed })
  await stop()
})

it('keeps the five-minute full sweep when the user refocuses Orca every minute', async () => {
  const { unsubscribe: stop } = await startReconciliation()
  // An in-place rewrite that leaves the entry directory's timestamps alone is only seen by a full sweep.
  fs.nodes.get(join(WORKTREES, 'w3', 'index'))!.mtimeMs = fs.clock++
  for (let minute = 0; minute < 6; minute += 1) {
    focus?.()
    await vi.advanceTimersByTimeAsync(60_000)
  }
  expect(events.some((event) => event.path.startsWith(join(WORKTREES, 'w3')))).toBe(true)
  await stop()
})

it('reconciles on focus again after a polling-fallback restart', async () => {
  const reconciliation = await startReconciliation()
  await reconciliation.unsubscribe()
  await reconciliation.ensureStarted()
  await vi.advanceTimersByTimeAsync(30_000)
  const added = addWorktreeEntry('after-restart')
  focus?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(events).toContainEqual({ type: 'create', path: added })
  await reconciliation.unsubscribe()
})

it('never scans more than the old 30 s cadence when focus changes every 30 s', async () => {
  const { unsubscribe: stop } = await startReconciliation()
  fs.stats = 0
  for (let step = 0; step < 20; step += 1) {
    await vi.advanceTimersByTimeAsync(30_000)
    focus?.()
  }
  await vi.advanceTimersByTimeAsync(0)
  // The old cadence spent 129,220 stats in ten idle minutes.
  expect(fs.stats).toBeLessThanOrEqual(129_220)
  await stop()
})

it('forces a full sweep when the window is revealed after a hide of 30 s or more', async () => {
  const { unsubscribe: stop } = await startReconciliation()
  hide()
  // `git worktree lock` without an entry-directory timestamp change and with the watcher event lost.
  const locked = join(WORKTREES, 'w5', 'locked')
  fs.nodes.set(locked, { dir: false, mtimeMs: fs.clock++, ino: fs.ino++ })
  await vi.advanceTimersByTimeAsync(61_000)
  reveal?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(events.some((event) => event.path.startsWith(join(WORKTREES, 'w5')))).toBe(true)
  await stop()
})

it('never scans more than the old 30 s cadence under hide/reveal churn', async () => {
  // [visible ms, hidden ms, stats the old cadence spent over ten minutes of that pattern]
  const patterns = [
    [30_000, 1_000, 129_220],
    [29_500, 1_000, 266_020],
    [45_000, 5_000, 144_420],
    [60_000, 10_000, 157_721],
    [1_000, 30_000, 266_020],
    [30_000, 30_000, 190_020]
  ]
  for (const [visibleMs, hiddenMs, oldCadenceStats] of patterns) {
    const { unsubscribe: stop } = await startReconciliation()
    fs.stats = 0
    for (let elapsed = 0; elapsed < 10 * 60_000; elapsed += visibleMs + hiddenMs) {
      await vi.advanceTimersByTimeAsync(visibleMs)
      hide()
      await vi.advanceTimersByTimeAsync(hiddenMs)
      reveal?.()
      focus?.()
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(fs.stats).toBeLessThanOrEqual(oldCadenceStats)
    await stop()
  }
})

it('runs only the reveal sweep when focus lands before show/restore', async () => {
  const { unsubscribe: stop } = await startReconciliation()
  hide()
  // Long enough that the timed sweep parks while hidden.
  await vi.advanceTimersByTimeAsync(301_000)
  fs.stats = 0
  visible = true
  focus?.()
  reveal?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(fs.stats).toBeLessThanOrEqual(FLEET * 7 + 1)
  await stop()
})

it('routes activity to a repo that joins this git directory on watcher sync', async () => {
  const reconciliation = await startReconciliation()
  await vi.advanceTimersByTimeAsync(30_000)
  const added = addWorktreeEntry('joined-repo-command')
  notifyWorktreeActivity('joined::/w')
  await vi.advanceTimersByTimeAsync(0)
  expect(events).not.toContainEqual({ type: 'create', path: added })
  repoIds = ['repo', 'joined']
  reconciliation.syncRepoIds()
  notifyWorktreeActivity('joined::/w')
  await vi.advanceTimersByTimeAsync(0)
  expect(events).toContainEqual({ type: 'create', path: added })
  await reconciliation.unsubscribe()
})

it('re-checks on agent turns and shell commands in this repo, never above the old cadence', async () => {
  const { unsubscribe: stop } = await startReconciliation()
  await vi.advanceTimersByTimeAsync(30_000)
  const added = addWorktreeEntry('agent-add')
  notifyWorktreeActivity('other-repo::/w')
  await vi.advanceTimersByTimeAsync(0)
  expect(events).toEqual([])
  notifyWorktreeActivity('repo::/w')
  await vi.advanceTimersByTimeAsync(0)
  expect(events).toContainEqual({ type: 'create', path: added })

  // 100 agents each finishing a turn every second for ten minutes.
  fs.stats = 0
  for (let second = 0; second < 600; second += 1) {
    for (let agent = 0; agent < 100; agent += 1) {
      notifyWorktreeActivity('repo::/w')
    }
    await vi.advanceTimersByTimeAsync(1_000)
  }
  // The old cadence's 129,220 for 1,900 worktrees, plus 68 for the one this test added.
  expect(fs.stats).toBeLessThanOrEqual(129_288)
  await stop()
})

it('forces the reveal sweep when a short hide spans where the old 30 s tick would fire', async () => {
  const { unsubscribe: stop } = await startReconciliation()
  await vi.advanceTimersByTimeAsync(29_500)
  hide()
  const locked = join(WORKTREES, 'w9', 'locked')
  fs.nodes.set(locked, { dir: false, mtimeMs: fs.clock++, ino: fs.ino++ })
  await vi.advanceTimersByTimeAsync(1_000)
  reveal?.()
  focus?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(events.some((event) => event.path.startsWith(join(WORKTREES, 'w9')))).toBe(true)
  await stop()
})

it('checks again once the throttle opens when activity lands inside it', async () => {
  const { unsubscribe: stop } = await startReconciliation()
  await vi.advanceTimersByTimeAsync(30_000)
  notifyWorktreeActivity('repo::/w')
  await vi.advanceTimersByTimeAsync(5_000)
  const added = addWorktreeEntry('second-command')
  notifyWorktreeActivity('repo::/w')
  notifyWorktreeActivity('repo::/w')
  await vi.advanceTimersByTimeAsync(0)
  expect(events).not.toContainEqual({ type: 'create', path: added })
  await vi.advanceTimersByTimeAsync(25_000)
  expect(events).toContainEqual({ type: 'create', path: added })
  await stop()
})

it('holds activity during a stalled scan without spinning timers', async () => {
  const { unsubscribe: stop } = await startReconciliation()
  await vi.advanceTimersByTimeAsync(30_000)
  let release = (): void => {}
  fs.stall = new Promise((resolve) => {
    release = resolve
  })
  notifyWorktreeActivity('repo::/w')
  await vi.advanceTimersByTimeAsync(0)
  notifyWorktreeActivity('repo::/w')
  await vi.advanceTimersByTimeAsync(60_000)
  // Only the five-minute sweep timer; a hung mount must not drive a retry loop.
  expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
  const added = addWorktreeEntry('after-stall')
  fs.stall = null
  release()
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(0)
  expect(events).toContainEqual({ type: 'create', path: added })
  await stop()
})

async function networkCadenceStats(activity: boolean): Promise<number> {
  const polling = await startGitCommonPolling(
    COMMON,
    (next) => events.push(...next),
    30_000,
    { isWindowVisible: () => true, onWindowBecameVisible: () => () => {} },
    undefined,
    false,
    () => [],
    { reconciliationFullScanEveryTicks: 10, minOnDemandScanIntervalMs: 30_000 }
  )
  // Real scans take time, so activity lands mid-scan and its retry can meet the due timed tick.
  fs.latencyMs = 1
  fs.stats = 0
  for (let step = 0; step < 6_000; step += 1) {
    if (activity) {
      polling.poke()
    }
    await vi.advanceTimersByTimeAsync(100)
  }
  const stats = fs.stats
  await polling.unsubscribe()
  // Let an in-flight scan finish so it does not count toward the next run.
  await vi.advanceTimersByTimeAsync(10_000)
  fs.latencyMs = 0
  return stats
}

it('keeps the 30 s network-volume cadence at its old cost under constant activity', async () => {
  const timedOnly = await networkCadenceStats(false)
  // Activity every 100 ms must merge into the timed scans, never add one.
  expect(await networkCadenceStats(true)).toBeLessThanOrEqual(timedOnly)
})

it('reports activity within 30 s even when a full sweep follows soon after the retry', async () => {
  const { unsubscribe: stop } = await startReconciliation()
  await vi.advanceTimersByTimeAsync(240_000)
  notifyWorktreeActivity('repo::/w')
  await vi.advanceTimersByTimeAsync(1_000)
  const added = addWorktreeEntry('before-sweep')
  notifyWorktreeActivity('repo::/w')
  // The retry opens at 270 s; the timed sweep at 300 s would be 59 s after the activity.
  await vi.advanceTimersByTimeAsync(30_000)
  expect(events).toContainEqual({ type: 'create', path: added })
  await stop()
})

it('forces the reveal sweep when reconciliation started while the window was hidden', async () => {
  visible = false
  const { unsubscribe: stop } = await startReconciliation()
  fs.nodes.set(join(WORKTREES, 'w11', 'locked'), { dir: false, mtimeMs: fs.clock++, ino: fs.ino++ })
  await vi.advanceTimersByTimeAsync(61_000)
  reveal?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(events.some((event) => event.path.startsWith(join(WORKTREES, 'w11')))).toBe(true)
  await stop()
})

// #54723: an activity poke stat'd every entry's in-place leaves on a 1,900-worktree repo.
it('bounds activity pokes to a rotating slice on large fleets while still detecting adds immediately', async () => {
  const { unsubscribe: stop } = await startReconciliation()
  await vi.advanceTimersByTimeAsync(30_000)
  fs.stats = 0
  const added = addWorktreeEntry('giant-poke-add')
  notifyWorktreeActivity('repo::/w')
  await vi.advanceTimersByTimeAsync(0)
  expect(events).toContainEqual({ type: 'create', path: added })
  // 1 worktreesDir stat + 7 stats for the newly added entry + bounded rotating-slice stats (256 * 3 = 768).
  expect(fs.stats).toBeLessThanOrEqual(800)
  // Prove we cut stats dramatically below a full 1,900-entry in-place sweep (5,700+ stats).
  expect(fs.stats).toBeLessThan(FLEET)
  await stop()
})

it('slices 5-minute sweeps on main-thread fallback when heavy host is paused', async () => {
  installWorktreeStatWorker(() => {
    throw new UtilityWorkerHostPausedError('Paused after repeated crashes')
  })
  const { unsubscribe: stop } = await startReconciliation()
  // Modify the last entry in place without changing its directory mtime; only a full cover catches it.
  const target = join(WORKTREES, `w${FLEET - 1}`)
  fs.nodes.get(join(target, 'index'))!.mtimeMs = fs.clock++
  fs.stats = 0
  await vi.advanceTimersByTimeAsync(37_500)
  // One 256-entry slice (<= 256 * 7 + 1 = 1,793 stats) rather than a 13,301-stat burst.
  expect(fs.stats).toBeGreaterThan(0)
  expect(fs.stats).toBeLessThanOrEqual(256 * 7 + 1)
  expect(events.some((event) => event.path.startsWith(target))).toBe(false)

  await vi.advanceTimersByTimeAsync(5 * 60_000 - 37_500)
  expect(events.some((event) => event.path.startsWith(target))).toBe(true)
  await stop()
})

it('preserves sliced 5-minute cadence after reveal and on failed timed sweep retries', async () => {
  let crashes = 0
  installWorktreeStatWorker(() => {
    if (crashes < 3) {
      crashes++
      throw new Error('transient crash')
    }
    throw new UtilityWorkerHostPausedError('Paused after repeated crashes')
  })
  const { unsubscribe: stop } = await startReconciliation()
  // Reveal sweep runs unsliced, then timed slices must still resume at 37.5 s to hold the 5-min bound.
  hide()
  await vi.advanceTimersByTimeAsync(61_000)
  reveal?.()
  await vi.advanceTimersByTimeAsync(0)

  const target = join(WORKTREES, `w${FLEET - 1}`)
  fs.nodes.get(join(target, 'index'))!.mtimeMs = fs.clock++
  fs.stats = 0
  await vi.advanceTimersByTimeAsync(37_500)
  expect(fs.stats).toBeGreaterThan(0)
  expect(fs.stats).toBeLessThanOrEqual(256 * 7 + 1)
  expect(events.some((event) => event.path.startsWith(target))).toBe(false)

  await vi.advanceTimersByTimeAsync(5 * 60_000 - 37_500)
  expect(events.some((event) => event.path.startsWith(target))).toBe(true)
  await stop()
})

it('keeps retried timed sweeps sliced when worker crashes trigger fallback mid-sweep', async () => {
  const { inProcessWorker } = await import('../../../worker-threads/in-process-worker.test-fixture')
  const dispatch = createWorktreeStatDispatcher()
  const worker = inProcessWorker(async (msg: Parameters<typeof dispatch>[0]) => {
    return (await dispatch(msg)) ?? new Promise(() => {})
  })
  let paused = true
  installWorktreeStatWorker(() => {
    if (paused) {
      throw new UtilityWorkerHostPausedError('Paused')
    }
    return worker.factory()
  })
  const { unsubscribe: stop } = await startReconciliation()
  // Baseline exists in local fallback; now unpause with a crashing worker before the timed slice.
  paused = false
  worker.controls.crashesOn = (msg) => msg.type === 'git-common'
  fs.stats = 0
  await vi.advanceTimersByTimeAsync(37_500)
  // 3 retries at 2 s each (+ setImmediate fake-timer ticks): crashes #1-#3 degrade; retry #4 runs sliced.
  await vi.advanceTimersByTimeAsync(2_000 * 3 + 100)
  expect(worker.controls.spawned).toBe(3)
  expect(fs.stats).toBeGreaterThan(0)
  expect(fs.stats).toBeLessThanOrEqual(256 * 7 + 1)
  await stop()
})
