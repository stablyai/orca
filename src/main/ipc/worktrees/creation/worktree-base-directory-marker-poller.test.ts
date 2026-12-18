import type * as FsPromises from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startBasePoller } from './worktree-base-directory-marker-poller'
import type { WorktreeBaseWatchTarget } from './worktree-base-directory-event-filter'

type Node = { dir: boolean; mtimeMs: number; ino: number }
const fs = vi.hoisted(() => ({ nodes: new Map<string, Node>(), clock: 1, ino: 1 }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const missing = (path: string): Error =>
    Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
  const stat = async (path: string) => {
    const node = fs.nodes.get(String(path))
    if (!node) {
      throw missing(String(path))
    }
    return { mtimeMs: node.mtimeMs, ctimeMs: node.mtimeMs, ino: node.ino }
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
// More worktrees than one backstop re-probe slice (64), so a marker can sit outside it.
const FLEET = 100
const POLL_INTERVAL_MS = 2_000

function touchParent(path: string): void {
  const parent = fs.nodes.get(dirname(path))
  if (parent) {
    parent.mtimeMs = fs.clock++
  }
}

function put(path: string, dir: boolean): void {
  fs.nodes.set(path, { dir, mtimeMs: fs.clock++, ino: fs.ino++ })
  touchParent(path)
}

function remove(path: string): void {
  fs.nodes.delete(path)
  touchParent(path)
}

beforeEach(() => {
  vi.useFakeTimers()
  fs.nodes.clear()
  put(ROOT, true)
  put(REPO_DIR, true)
  for (let i = 0; i < FLEET; i += 1) {
    put(join(REPO_DIR, `wt-${i}`), true)
    put(join(REPO_DIR, `wt-${i}`, '.git'), false)
  }
})

afterEach(() => {
  vi.useRealTimers()
})

it('emits create for a marker removed while hidden and re-created after reveal', async () => {
  const target: WorktreeBaseWatchTarget = {
    key: `base:local:${ROOT}`,
    kind: 'base',
    path: ROOT,
    repos: new Map([['repo-1', { repoId: 'repo-1', repoName: 'orca', nestWorkspaces: true }]])
  }
  let visible = true
  let reveal: (() => void) | null = null
  const events: { type: string; path: string }[] = []
  const sub = await startBasePoller(
    target,
    () => target.repos,
    (batch) => events.push(...batch),
    POLL_INTERVAL_MS,
    {
      isWindowVisible: () => visible,
      onWindowBecameVisible: (listener) => {
        reveal = listener
        return () => {}
      }
    },
    {}
  )
  try {
    visible = false
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    // Outside the first re-probe slice; its own directory changes, not a gate directory.
    const marker = join(REPO_DIR, `wt-${FLEET - 1}`, '.git')
    remove(marker)
    visible = true
    reveal!()
    await vi.advanceTimersByTimeAsync(0)
    put(marker, false)
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2)
    expect(events).toContainEqual({ type: 'create', path: marker })
  } finally {
    await sub.unsubscribe()
  }
})
