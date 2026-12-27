import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import { toRemoteRuntimePtyId } from '../../../shared/remote-runtime/remote-runtime-pty-id'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  diffPublishedLayouts,
  indexPublishedLayout
} from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutChangeFrame } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { toWebTerminalSurfaceTabId } from '../../../shared/workspace-layout/terminal-surface-id'
import {
  RemoteServerLayoutCache,
  verifyRemoteServerLayoutCacheOracle
} from './remote-server-layout-cache'

beforeEach(() => vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1'))
afterEach(() => vi.unstubAllEnvs())

const ENV = 'env-remote-1'
const WS_A = 'repo::/ws-a'
const WS_B = 'repo::/ws-b'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

function makeLayout(
  worktreeId: string,
  groups: { id: string; tabIds: string[] }[],
  tabs: PublishedWorkspaceLayout['tabs']
): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups,
    tabs,
    editorFiles: [],
    browserTabs: []
  }
}

function terminalTab(
  id: string,
  leafId: string,
  opts: { ptyId?: string; terminalHandle?: string; title?: string } = {}
): PublishedWorkspaceLayout['tabs'][number] {
  return {
    id,
    kind: 'terminal',
    entityId: id,
    executionHostId: 'local',
    createdAt: 1,
    customTitle: opts.title ?? null,
    color: null,
    terminal: {
      root: { type: 'leaf', leafId },
      panes: [
        {
          leafId,
          ...(opts.ptyId ? { ptyId: opts.ptyId } : {}),
          ...(opts.terminalHandle ? { terminalHandle: opts.terminalHandle } : {})
        }
      ]
    }
  }
}

describe('RemoteServerLayoutCache state machine and full-recompute oracle', () => {
  it('applies snapshots, gapless records, same-epoch reconnect diffs, new-epoch resets, and disconnect preservation', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    const appliedFrames: WorkspaceLayoutChangeFrame[] = []

    const wsA1 = makeLayout(
      WS_A,
      [{ id: 'g-1', tabIds: ['tab-1'] }],
      [terminalTab('tab-1', LEAF_1, { ptyId: 'pty-1', terminalHandle: 'h-1', title: 'Shell 1' })]
    )
    const wsB1 = makeLayout(
      WS_B,
      [{ id: 'g-b', tabIds: ['tab-b'] }],
      [terminalTab('tab-b', LEAF_2, { ptyId: 'pty-b', terminalHandle: 'h-b' })]
    )

    // Before first snapshot: cache has no live snapshot and exposes no desktop layout.
    expect(cache.hadLiveSnapshot).toBe(false)
    expect(cache.desktopLayout(WS_A)).toBeUndefined()

    // 1. First live snapshot populates cache and indexes.
    const snap1: WorkspaceLayoutChangeFrame = {
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 1,
      workspaces: [
        { key: WS_A, layout: wsA1 },
        { key: WS_B, layout: wsB1 }
      ]
    }
    expect(cache.applyFrame(snap1).kind).toBe('reset')
    appliedFrames.push(snap1)
    expect(cache.hadLiveSnapshot).toBe(true)
    verifyRemoteServerLayoutCacheOracle(cache, appliedFrames)

    // Desktop-translated layout maps terminal tab IDs and binds terminalHandle directly.
    const desktopA = cache.desktopLayout(WS_A)!
    expect(desktopA.layout.tabs[0]?.id).toBe(toWebTerminalSurfaceTabId('tab-1'))
    expect(desktopA.layout.leaves?.[LEAF_1]?.ptyId).toBe(toRemoteRuntimePtyId('h-1', ENV))
    expect(cache.serverTabId(WS_A, toWebTerminalSurfaceTabId('tab-1'))).toBe('tab-1')

    // 2. Gapless records frame updates handle.
    const wsA2 = makeLayout(
      WS_A,
      [{ id: 'g-1', tabIds: ['tab-1'] }],
      [terminalTab('tab-1', LEAF_1, { ptyId: 'pty-1', terminalHandle: 'h-2', title: 'Shell 1' })]
    )
    const diff12 = diffPublishedLayouts(
      WS_A,
      indexPublishedLayout(wsA1),
      indexPublishedLayout(wsA2),
      wsA2
    )!
    const rec2: WorkspaceLayoutChangeFrame = {
      type: 'records',
      epoch: 'epoch-1',
      seq: 2,
      workspaces: [diff12]
    }
    expect(cache.applyFrame(rec2).kind).toBe('records')
    appliedFrames.push(rec2)
    verifyRemoteServerLayoutCacheOracle(cache, appliedFrames)

    // 3. Sequence gap returns resync without mutating cache.
    const gapFrame: WorkspaceLayoutChangeFrame = {
      type: 'records',
      epoch: 'epoch-1',
      seq: 4,
      workspaces: [{ key: WS_B, change: 'removed' }]
    }
    expect(cache.applyFrame(gapFrame).kind).toBe('resync')
    expect(cache.get(WS_B)).toBeDefined()
    verifyRemoteServerLayoutCacheOracle(cache, appliedFrames)

    // 4. Transient disconnect preserves read-only cached layouts (never wipes tabs).
    cache.markReconnecting()
    expect(cache.status).toBe('reconnecting')
    expect(cache.get(WS_A)).toBeDefined()
    expect(cache.get(WS_B)).toBeDefined()

    // 5. Reconnect to SAME epoch diffs against cache (WS_A unchanged, WS_B removed).
    const reconnectSnap: WorkspaceLayoutChangeFrame = {
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 5,
      workspaces: [{ key: WS_A, layout: wsA2 }]
    }
    const reconnectResult = cache.applyFrame(reconnectSnap)
    expect(reconnectResult).toEqual({
      kind: 'records',
      epoch: 'epoch-1',
      seq: 5,
      workspaces: [{ key: WS_B, change: 'removed' }]
    })
    appliedFrames.push(reconnectSnap)
    verifyRemoteServerLayoutCacheOracle(cache, appliedFrames)

    // 6. Server restart (NEW epoch) atomically replaces without leaking stale workspaces.
    const wsARestarted = makeLayout(
      WS_A,
      [{ id: 'g-1', tabIds: ['tab-1'] }],
      [terminalTab('tab-1', LEAF_1, { ptyId: 'pty-9', terminalHandle: 'h-9', title: 'Shell 1' })]
    )
    const restartSnap: WorkspaceLayoutChangeFrame = {
      type: 'snapshot',
      epoch: 'epoch-2',
      seq: 1,
      workspaces: [{ key: WS_A, layout: wsARestarted }]
    }
    expect(cache.applyFrame(restartSnap).kind).toBe('reset')
    appliedFrames.push(restartSnap)
    expect(cache.epoch).toBe('epoch-2')
    expect(cache.desktopLayout(WS_A)?.layout.leaves?.[LEAF_1]?.ptyId).toBe(
      toRemoteRuntimePtyId('h-9', ENV)
    )
    verifyRemoteServerLayoutCacheOracle(cache, appliedFrames)
  })
})
