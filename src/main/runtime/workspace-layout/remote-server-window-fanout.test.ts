import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamFrame } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { WindowGroupShareProjector } from '../terminal/surface/window-layout-group-share'
import { RemoteServerLayoutCache } from './remote-server-layout-cache'
import { RemoteServerWindowFanout } from './remote-server-window-fanout'

const ENV = 'env-fanout-1'
const HOST_ID = toRuntimeExecutionHostId(ENV)
const WS_A = 'repo::/ws-a'
const WS_B = 'repo::/ws-b'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

function makeLayout(worktreeId: string): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups: [
      { id: 'g-1', tabIds: ['tab-1'] },
      { id: 'g-2', tabIds: ['tab-2'] }
    ],
    tabs: [
      {
        id: 'tab-1',
        kind: 'terminal',
        entityId: 'tab-1',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: null,
        color: null,
        terminal: { root: { type: 'leaf', leafId: LEAF_1 }, panes: [{ leafId: LEAF_1 }] }
      },
      {
        id: 'tab-2',
        kind: 'terminal',
        entityId: 'tab-2',
        executionHostId: 'local',
        createdAt: 2,
        customTitle: null,
        color: null,
        terminal: { root: { type: 'leaf', leafId: LEAF_2 }, panes: [{ leafId: LEAF_2 }] }
      }
    ],
    editorFiles: [],
    browserTabs: []
  }
}

describe('RemoteServerWindowFanout (ipc#8 and ipc#10)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('emits removed in the epoch branch of publishOwnerChange when a workspace was removed while held (ipc#8)', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    const shareOf = (): WorkspaceShare => ({ kind: 'all' })
    const fanout = new RemoteServerWindowFanout(cache, shareOf, () => {})

    const frames: WorkspaceLayoutStreamFrame[] = []
    const sub = fanout.subscribe({
      subscriptionId: 'sub-main',
      windowKey: MAIN_WINDOW_KEY,
      emit: (frame) => frames.push(frame)
    })

    const snap = cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 1,
      workspaces: [{ key: WS_A, layout: makeLayout(WS_A) }]
    })
    expect(snap.kind).toBe('reset')
    if (snap.kind !== 'resync') {
      fanout.fanout(snap)
    }
    expect(frames).toHaveLength(1)
    expect(frames[0]?.type).toBe('snapshot')

    // Hold WS_A during an in-flight transfer while another client removes it on the server.
    const release = fanout.holdWorkspace(WS_A)
    const removed = cache.applyFrame({
      type: 'records',
      epoch: 'ep-1',
      seq: 2,
      workspaces: [{ key: WS_A, change: 'removed' }]
    })
    expect(removed.kind).toBe('records')
    if (removed.kind !== 'resync') {
      fanout.fanout(removed)
    }
    // Held: nothing emitted yet.
    expect(frames).toHaveLength(1)

    // Releasing the hold flushes heldDirty via publishOwnerChange; the missing layout must emit `removed`.
    release(true)
    expect(frames).toHaveLength(2)
    expect(frames[1]).toEqual({
      type: 'records',
      epoch: 'ep-1',
      seq: 1,
      sourceSeq: 2,
      workspaces: [{ key: WS_A, change: 'removed' }]
    })

    sub.unsubscribe()
  })

  it('forgets split group projections for workspaces removed across an epoch reset (ipc#10)', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    const shares = new Map<WorkspaceIdentity, WorkspaceShare>([
      [workspaceIdentityOf(HOST_ID, WS_A), { kind: 'groups', groupIds: new Set(['g-1']) }],
      [workspaceIdentityOf(HOST_ID, WS_B), { kind: 'groups', groupIds: new Set(['g-1']) }]
    ])
    const fanout = new RemoteServerWindowFanout(
      cache,
      (_windowKey, ws) => shares.get(ws) ?? { kind: 'none' },
      () => {}
    )

    const frames: WorkspaceLayoutStreamFrame[] = []
    const sub = fanout.subscribe({
      subscriptionId: 'sub-tab',
      windowKey: 'win-tab',
      emit: (frame) => frames.push(frame)
    })

    const snap1 = cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 1,
      workspaces: [
        { key: WS_A, layout: makeLayout(WS_A) },
        { key: WS_B, layout: makeLayout(WS_B) }
      ]
    })
    if (snap1.kind !== 'resync') {
      fanout.fanout(snap1)
    }

    const forgetSpy = vi.spyOn(WindowGroupShareProjector.prototype, 'forget')

    // Server restarts with a new epoch where WS_A no longer exists.
    const snap2 = cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-2',
      seq: 1,
      workspaces: [{ key: WS_B, layout: makeLayout(WS_B) }]
    })
    expect(snap2.kind).toBe('reset')
    if (snap2.kind !== 'resync') {
      fanout.fanout(snap2)
    }

    expect(forgetSpy).toHaveBeenCalledWith(WS_A)
    expect(forgetSpy).toHaveBeenCalledWith(WS_B)

    sub.unsubscribe()
  })
})
