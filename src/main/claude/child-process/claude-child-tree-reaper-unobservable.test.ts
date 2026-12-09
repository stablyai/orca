import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import type { DescendantSnapshot } from '../../pty/process-retirement/pty-descendant-termination'
import { createClaudeChildTreeReaper } from './claude-agent-sdk-exit-proof'
import { mergeClaudeDescendantSnapshots } from './claude-child-tree-snapshot'

const ROOT_PID = 42_420
const LIVE_ROOT_TREE: DescendantSnapshot = {
  root: { pid: ROOT_PID, startedAt: 'Sun Dec  6 11:00:00 2026' },
  rootPgid: ROOT_PID,
  descendants: [],
  capturedAtMs: 0
}

const CHILD = { pid: 42_421, ppid: ROOT_PID, pgid: ROOT_PID, startedAt: 'Sun Dec  6 11:00:01 2026' }

function createLiveRoot() {
  return Object.assign(new EventEmitter(), {
    pid: ROOT_PID,
    exitCode: null,
    signalCode: null,
    kill: () => true
  })
}

function reaperOver(capture: () => Promise<DescendantSnapshot | null>) {
  const root = { exited: false }
  const reaper = createClaudeChildTreeReaper(createLiveRoot(), {
    site: 'test',
    platform: 'linux',
    exited: () => root.exited,
    captureDescendants: capture
  })
  return { reaper, root }
}

describe('a tree reaper whose root exited', () => {
  it('reports the tree unobservable once the root exited with no snapshot held', async () => {
    const { reaper, root } = reaperOver(async () => null)

    // The read failed while the root lived: a later capture may still succeed.
    expect(await reaper.reap()).toBe('unverifiable')
    expect(reaper.treeUnobservable).toBe(false)

    // No capture ran after the exit, yet none can be admitted any more.
    root.exited = true
    expect(reaper.treeUnobservable).toBe(true)
    expect(await reaper.reap()).toBe('unverifiable')
    expect(reaper.treeUnobservable).toBe(true)
  })

  it('keeps a tree observable while it holds a snapshot taken before the exit', async () => {
    const { reaper, root } = reaperOver(async () => LIVE_ROOT_TREE)

    await reaper.capture()
    root.exited = true

    expect(reaper.treeUnobservable).toBe(false)
    expect(await reaper.reap()).toBe('exited')
  })

  it('keeps a tree observed once it was seen, even after a root-conflict refresh discards the snapshot', async () => {
    const captures: DescendantSnapshot[] = [
      { ...LIVE_ROOT_TREE, descendants: [CHILD] },
      {
        ...LIVE_ROOT_TREE,
        root: { pid: ROOT_PID, startedAt: 'Sun Dec  6 11:05:00 2026' },
        descendants: [CHILD]
      }
    ]
    const { reaper, root } = reaperOver(async () => captures.shift() ?? null)

    await reaper.capture()
    await reaper.refresh?.()
    root.exited = true

    // Its descendants were known, so the group's absence alone must not settle the close.
    expect(await reaper.reap()).toBe('unverifiable')
    expect(reaper.treeUnobservable).toBe(false)
  })

  it('supersedes a setpgid or PID-reused descendant under the same live root without wedging reap', async () => {
    const detached = {
      pid: 42_422,
      ppid: ROOT_PID,
      pgid: 42_422,
      startedAt: 'Sun Dec  6 11:00:01 2026'
    }
    const movedGroup = { ...CHILD, pgid: CHILD.pid }
    const reusedChild = { ...CHILD, pgid: ROOT_PID, startedAt: 'Sun Dec  6 11:05:00 2026' }
    const captures: DescendantSnapshot[] = [
      { ...LIVE_ROOT_TREE, descendants: [CHILD, detached], capturedAtMs: 1_000 },
      { ...LIVE_ROOT_TREE, descendants: [movedGroup], capturedAtMs: 2_000 },
      { ...LIVE_ROOT_TREE, descendants: [reusedChild], capturedAtMs: 3_000 }
    ]
    const seenSnapshots: DescendantSnapshot[] = []
    const root = { exited: false }
    const reaper = createClaudeChildTreeReaper(createLiveRoot(), {
      site: 'test',
      platform: 'linux',
      exited: () => root.exited,
      captureDescendants: async () => captures.shift() ?? null,
      terminateDescendants: async (snapshot) => {
        seenSnapshots.push(snapshot)
        return 'exited'
      }
    })

    await reaper.capture()
    await reaper.refresh?.()
    await reaper.refresh?.()
    root.exited = true

    expect(await reaper.reap()).toBe('exited')
    expect(seenSnapshots).toHaveLength(1)
    expect(seenSnapshots[0]).toMatchObject({
      descendants: [reusedChild, detached],
      capturedAtMs: 3_000,
      capturedAtMsByPid: { [String(CHILD.pid)]: 3_000, [String(detached.pid)]: 1_000 }
    })
  })

  it('rejects backward-timestamp or intra-snapshot conflicting descendant rows', () => {
    const older: DescendantSnapshot = {
      ...LIVE_ROOT_TREE,
      descendants: [CHILD],
      capturedAtMs: 2_000
    }
    const newerRowOlderTimestamp: DescendantSnapshot = {
      ...LIVE_ROOT_TREE,
      descendants: [{ ...CHILD, startedAt: 'Sun Dec  6 11:05:00 2026' }],
      capturedAtMs: 1_000
    }
    const duplicateInNext: DescendantSnapshot = {
      ...LIVE_ROOT_TREE,
      descendants: [CHILD, { ...CHILD, pgid: CHILD.pid }],
      capturedAtMs: 3_000
    }

    expect(mergeClaudeDescendantSnapshots(older, newerRowOlderTimestamp)).toBeNull()
    expect(mergeClaudeDescendantSnapshots(older, duplicateInNext)).toBeNull()
  })
})
