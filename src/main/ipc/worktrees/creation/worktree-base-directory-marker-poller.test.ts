import type * as FsPromises from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  startBasePoller,
  WORKTREE_BASE_BACKSTOP_TICKS
} from './worktree-base-directory-marker-poller'
import type { WorktreeBaseWatchTarget } from './worktree-base-directory-event-filter'

type Node = { dir: boolean; mtimeMs: number; ino: number }
const fs = vi.hoisted(() => ({
  nodes: new Map<string, Node>(),
  clock: 1,
  ino: 1
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const missing = (path: string): Error =>
    Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
  const stat = async (path: string) => {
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

function put(path: string, dir: boolean): void {
  fs.nodes.set(path, { dir, mtimeMs: fs.clock++, ino: fs.ino++ })
  const parent = fs.nodes.get(dirname(path))
  if (parent) {
    parent.mtimeMs = fs.clock++
  }
}

function removeTree(path: string): void {
  for (const key of fs.nodes.keys()) {
    if (key === path || key.startsWith(`${path}/`) || key.startsWith(`${path}\\`)) {
      fs.nodes.delete(key)
    }
  }
  const parent = fs.nodes.get(dirname(path))
  if (parent) {
    parent.mtimeMs = fs.clock++
  }
}

describe('startBasePoller', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    fs.nodes.clear()
    put(ROOT, true)
    put(REPO_DIR, true)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('detects added, removed, and recreated worktree directories across gate changes and backstop ticks', async () => {
    const initialWt = join(REPO_DIR, 'wt-initial')
    put(initialWt, true)
    put(join(initialWt, '.git'), false)

    const target: WorktreeBaseWatchTarget = {
      key: `base:local:${ROOT}`,
      kind: 'base',
      path: ROOT,
      repos: new Map([['repo-1', { repoId: 'repo-1', repoName: 'orca', nestWorkspaces: true }]])
    }

    const events: { type: string; path: string }[] = []
    const sub = await startBasePoller(
      target,
      () => target.repos,
      (batch) => events.push(...batch),
      1_000,
      { isWindowVisible: () => true, onWindowBecameVisible: () => () => {} },
      {}
    )

    try {
      // Steady-state backstop cycle emits nothing.
      await vi.advanceTimersByTimeAsync(1_000 * WORKTREE_BASE_BACKSTOP_TICKS)
      expect(events).toEqual([])

      // Adding a new worktree triggers gate-dir rescan and emits create.
      const addedWt = join(REPO_DIR, 'wt-added')
      put(addedWt, true)
      put(join(addedWt, '.git'), false)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(events).toContainEqual({ type: 'create', path: join(addedWt, '.git') })

      // Removing a worktree directory emits delete.
      removeTree(initialWt)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(events).toContainEqual({ type: 'delete', path: initialWt })

      // Recreating a worktree directory without `.git` yet, then adding `.git`, emits create.
      events.length = 0
      put(initialWt, true)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(events).toEqual([])
      put(join(initialWt, '.git'), false)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(events).toContainEqual({ type: 'create', path: join(initialWt, '.git') })
    } finally {
      await sub.unsubscribe()
    }
  })
})
