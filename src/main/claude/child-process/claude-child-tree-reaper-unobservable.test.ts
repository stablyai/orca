import { describe, expect, it } from 'vitest'
import type { DescendantSnapshot } from '../../pty/process-retirement/pty-descendant-termination'
import { createClaudeChildTreeReaper } from './claude-agent-sdk-exit-proof'

const ROOT_PID = 42_420
const LIVE_ROOT_TREE: DescendantSnapshot = {
  root: { pid: ROOT_PID, startedAt: 'Sun Dec  6 11:00:00 2026' },
  rootPgid: ROOT_PID,
  descendants: [],
  capturedAtMs: 0
}

const CHILD = { pid: 42_421, ppid: ROOT_PID, pgid: ROOT_PID, startedAt: 'Sun Dec  6 11:00:01 2026' }

function reaperOver(capture: () => Promise<DescendantSnapshot | null>) {
  const root = { exited: false }
  const reaper = createClaudeChildTreeReaper(
    { pid: ROOT_PID, kill: () => true },
    {
      site: 'test',
      platform: 'linux',
      exited: () => root.exited,
      captureDescendants: capture
    }
  )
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

  it('keeps a tree observed once it was seen, even after a refresh discards the snapshot', async () => {
    // The same pid under another start time: the held rows no longer identify the descendants.
    const captures: DescendantSnapshot[] = [
      { ...LIVE_ROOT_TREE, descendants: [CHILD] },
      { ...LIVE_ROOT_TREE, descendants: [{ ...CHILD, startedAt: 'Sun Dec  6 11:05:00 2026' }] }
    ]
    const { reaper, root } = reaperOver(async () => captures.shift() ?? null)

    await reaper.capture()
    await reaper.refresh?.()
    root.exited = true

    // Its descendants were known, so the group's absence alone must not settle the close.
    expect(await reaper.reap()).toBe('unverifiable')
    expect(reaper.treeUnobservable).toBe(false)
  })
})
