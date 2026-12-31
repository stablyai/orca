import type * as FsPromises from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  startBasePoller,
  WORKTREE_BASE_BACKSTOP_TICKS
} from './worktree-base-directory-marker-poller'
import type { WorktreeBaseWatchTarget } from './worktree-base-directory-event-filter'

// Perf contract (#54723): backstop ticks on large worktree fleets must carry confirmed `.git` markers
// forward and re-probe only a bounded rotating slice instead of stat'ing all N worktrees.

type Node = { dir: boolean; mtimeMs: number; ino: number }
const fs = vi.hoisted(() => ({
  nodes: new Map<string, Node>(),
  markerStats: 0,
  clock: 1,
  ino: 1
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const missing = (path: string): Error =>
    Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
  const stat = async (path: string) => {
    const key = String(path)
    if (basename(key) === '.git') {
      fs.markerStats += 1
    }
    const node = fs.nodes.get(key)
    if (!node) {
      throw missing(key)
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
    const key = String(path)
    if (!fs.nodes.get(key)?.dir) {
      throw missing(key)
    }
    return [...fs.nodes.keys()]
      .filter((child) => dirname(child) === key)
      .map((child) => ({
        name: basename(child),
        isDirectory: () => fs.nodes.get(child)!.dir,
        isSymbolicLink: () => false
      }))
  }
  return { ...actual, stat, readdir }
})

const ROOT = join('/', 'workspaces')
const REPO_DIR = join(ROOT, 'orca')
const FLEET = 320
const POLL_INTERVAL_MS = 2_000

function put(path: string, dir: boolean): void {
  fs.nodes.set(path, { dir, mtimeMs: fs.clock++, ino: fs.ino++ })
  const parent = fs.nodes.get(dirname(path))
  if (parent) {
    parent.mtimeMs = fs.clock++
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  fs.nodes.clear()
  fs.markerStats = 0
  put(ROOT, true)
  put(REPO_DIR, true)
  for (let i = 0; i < FLEET; i += 1) {
    const wt = join(REPO_DIR, `wt-${i}`)
    put(wt, true)
    put(join(wt, '.git'), false)
  }
})

afterEach(() => {
  vi.useRealTimers()
})

it('bounds .git marker stats to a rotating slice across steady-state backstop ticks', async () => {
  const target: WorktreeBaseWatchTarget = {
    key: `base:local:${ROOT}`,
    kind: 'base',
    path: ROOT,
    repos: new Map([['repo-1', { repoId: 'repo-1', repoName: 'orca', nestWorkspaces: true }]])
  }

  const events: { type: string; path: string }[] = []
  let fullScans = 0
  const sub = await startBasePoller(
    target,
    () => target.repos,
    (batch) => events.push(...batch),
    POLL_INTERVAL_MS,
    { isWindowVisible: () => true, onWindowBecameVisible: () => () => {} },
    {
      onFullScan: () => {
        fullScans += 1
      }
    }
  )

  try {
    // Initial snapshot probes every candidate once.
    expect(fs.markerStats).toBe(FLEET)
    fs.markerStats = 0

    // Run 3 backstop cycles under steady state.
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * WORKTREE_BASE_BACKSTOP_TICKS * 3)
    expect(fullScans).toBe(3)
    // Rotating 64-entry slice per backstop tick (192 total) vs 960 for full re-probing.
    expect(fs.markerStats).toBeLessThanOrEqual(64 * fullScans)
    expect(fs.markerStats).toBeLessThan(FLEET)
    expect(events).toEqual([])
  } finally {
    await sub.unsubscribe()
  }
})
