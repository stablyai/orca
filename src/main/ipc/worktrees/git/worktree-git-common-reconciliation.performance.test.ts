import type * as FsPromises from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WorktreeBasePollEvent } from '../creation/worktree-base-directory-poller'
import { createGitCommonWatchReconciliation } from './worktree-git-common-watch-reconciliation'
import {
  notifyWorktreeActivity,
  onRepoActivity
} from '../../../workspaces/catalog/worktree-activity-signal'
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
      onWindowHidden: () => () => {},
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
