// Full-recompute parity between MutableWorkspaceLayoutCache and pure applyLayoutFrame, plus frame-sync flush parity.

import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { stableJson } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutChangeFrame } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  applyLayoutFrame,
  EMPTY_WORKSPACE_LAYOUT_CACHE,
  MutableWorkspaceLayoutCache,
  type WorkspaceLayoutCache
} from './workspace-layout-cache'

function makeLayout(
  key: string,
  tabId: string,
  leafId: string,
  liveTitle: string
): PublishedWorkspaceLayout {
  return {
    worktreeId: key,
    groups: [{ id: `grp-${tabId}`, tabIds: [tabId] }],
    groupLayout: { type: 'leaf', groupId: `grp-${tabId}` },
    tabs: [
      {
        id: tabId,
        kind: 'terminal',
        entityId: tabId,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 1_700_000_000_000,
        customTitle: null,
        color: null,
        terminal: {
          root: { type: 'leaf', leafId },
          panes: [{ leafId, ptyId: `pty-${tabId}`, liveTitle }]
        }
      }
    ],
    editorFiles: [],
    browserTabs: []
  }
}

const KEY_A = 'repo-1::/work/a'
const KEY_B = 'repo-1::/work/b'
const KEY_C = 'repo-1::/work/c'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const LEAF_C = '33333333-3333-4333-8333-333333333333'

describe('MutableWorkspaceLayoutCache full-recompute parity', () => {
  it('matches pure applyLayoutFrame across snapshot, workspace, records, and removed frames while tracking version accurately', () => {
    const mutable = new MutableWorkspaceLayoutCache()
    let reference: WorkspaceLayoutCache = EMPTY_WORKSPACE_LAYOUT_CACHE

    const steps: { name: string; frame: WorkspaceLayoutChangeFrame; expectVersionBump: boolean }[] =
      [
        {
          name: 'initial snapshot',
          frame: {
            type: 'snapshot',
            epoch: 'e1',
            seq: 1,
            workspaces: [
              { key: KEY_A, layout: makeLayout(KEY_A, 'tab-a', LEAF_A, 'A0') },
              { key: KEY_B, layout: makeLayout(KEY_B, 'tab-b', LEAF_B, 'B0') }
            ]
          },
          expectVersionBump: true
        },
        {
          name: 'identical reconnect snapshot keeps entries and version',
          frame: {
            type: 'snapshot',
            epoch: 'e1',
            seq: 1,
            workspaces: [
              { key: KEY_A, layout: makeLayout(KEY_A, 'tab-a', LEAF_A, 'A0') },
              { key: KEY_B, layout: makeLayout(KEY_B, 'tab-b', LEAF_B, 'B0') }
            ]
          },
          expectVersionBump: false
        },
        {
          name: 'single-workspace records frame updates live title',
          frame: {
            type: 'records',
            epoch: 'e1',
            seq: 2,
            workspaces: [
              {
                change: 'records',
                key: KEY_A,
                paneTrees: {
                  set: [
                    {
                      tabId: 'tab-a',
                      root: { type: 'leaf', leafId: LEAF_A },
                      panes: [{ leafId: LEAF_A, liveTitle: 'A1' }]
                    }
                  ]
                }
              }
            ]
          },
          expectVersionBump: true
        },
        {
          name: 'empty records frame is a no-op',
          frame: {
            type: 'records',
            epoch: 'e1',
            seq: 3,
            workspaces: []
          },
          expectVersionBump: false
        },
        {
          name: 'workspace frame adds a new workspace',
          frame: {
            type: 'workspace',
            key: KEY_C,
            layout: makeLayout(KEY_C, 'tab-c', LEAF_C, 'C0')
          },
          expectVersionBump: true
        },
        {
          name: 'multi-workspace records frame touches same key twice and removes another',
          frame: {
            type: 'records',
            epoch: 'e1',
            seq: 4,
            workspaces: [
              {
                change: 'records',
                key: KEY_A,
                paneTrees: {
                  set: [
                    {
                      tabId: 'tab-a',
                      root: { type: 'leaf', leafId: LEAF_A },
                      panes: [{ leafId: LEAF_A, liveTitle: 'A2' }]
                    }
                  ]
                }
              },
              {
                change: 'records',
                key: KEY_A,
                bindings: { set: [{ leafId: LEAF_A, ptyId: 'pty-tab-a-2', ptyGeneration: 2 }] }
              },
              {
                change: 'removed',
                key: KEY_C
              }
            ]
          },
          expectVersionBump: true
        },
        {
          name: 'removed frame for absent key is a no-op',
          frame: {
            type: 'removed',
            key: KEY_C
          },
          expectVersionBump: false
        },
        {
          name: 'removed frame for present key removes it',
          frame: {
            type: 'removed',
            key: KEY_B
          },
          expectVersionBump: true
        },
        {
          name: 'reconnect snapshot replaces removed/changed keys and reuses unchanged entry identity',
          frame: {
            type: 'snapshot',
            epoch: 'e2',
            seq: 1,
            workspaces: [
              { key: KEY_A, layout: structuredClone(makeLayout(KEY_A, 'tab-a', LEAF_A, 'A2')) },
              { key: KEY_C, layout: makeLayout(KEY_C, 'tab-c', LEAF_C, 'C1') }
            ]
          },
          expectVersionBump: true
        }
      ]

    for (const step of steps) {
      const versionBefore = mutable.version
      const beforeKeys = Object.fromEntries(Object.entries(mutable.current).map(([k, v]) => [k, v]))
      const delta = mutable.apply(step.frame)
      reference = applyLayoutFrame(reference, step.frame)

      expect(stableJson(mutable.current), step.name).toBe(stableJson(reference))
      expect(mutable.size, step.name).toBe(Object.keys(reference).length)
      expect(delta.changed, step.name).toBe(step.expectVersionBump)
      expect(mutable.version, step.name).toBe(
        step.expectVersionBump ? versionBefore + 1 : versionBefore
      )
      for (const [key, prev] of delta.previous) {
        expect(prev, `${step.name} previous[${key}]`).toBe(beforeKeys[key])
      }
    }

    // Reconnect snapshot preserves object identity for unchanged workspaces.
    const unchangedA = mutable.get(KEY_A)
    const reconnect = mutable.apply({
      type: 'snapshot',
      epoch: 'e3',
      seq: 1,
      workspaces: [
        { key: KEY_A, layout: structuredClone(unchangedA!) },
        { key: KEY_C, layout: makeLayout(KEY_C, 'tab-c', LEAF_C, 'C2') }
      ]
    })
    expect(reconnect.changed).toBe(true)
    expect(mutable.get(KEY_A)).toBe(unchangedA)
  })

  it('leaves entries, size, and version unchanged when a multi-workspace records frame throws', () => {
    const mutable = new MutableWorkspaceLayoutCache()
    mutable.apply({
      type: 'snapshot',
      epoch: 'e1',
      seq: 1,
      workspaces: [{ key: KEY_A, layout: makeLayout(KEY_A, 'tab-a', LEAF_A, 'A0') }]
    })
    const snapshotBefore = stableJson(mutable.current)
    const versionBefore = mutable.version
    const sizeBefore = mutable.size

    expect(() =>
      mutable.apply({
        type: 'records',
        epoch: 'e1',
        seq: 2,
        workspaces: [
          {
            change: 'records',
            key: KEY_A,
            paneTrees: {
              set: [
                {
                  tabId: 'tab-a',
                  root: { type: 'leaf', leafId: LEAF_A },
                  panes: [{ leafId: LEAF_A, liveTitle: 'A1' }]
                }
              ]
            }
          },
          // Invalid: delta records for a workspace absent from cache must throw.
          {
            change: 'records',
            key: KEY_B,
            paneTrees: {
              set: [
                {
                  tabId: 'tab-b',
                  root: { type: 'leaf', leafId: LEAF_B },
                  panes: [{ leafId: LEAF_B, liveTitle: 'B1' }]
                }
              ]
            }
          }
        ]
      })
    ).toThrow()

    expect(stableJson(mutable.current)).toBe(snapshotBefore)
    expect(mutable.version).toBe(versionBefore)
    expect(mutable.size).toBe(sizeBefore)
  })

  it('coheres with openWorkspaceLayoutFrameSync full-recompute check across multi-frame flushes', async () => {
    const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    let onFrame: ((frame: WorkspaceLayoutChangeFrame) => void) | null = null
    vi.resetModules()
    vi.doMock('@/runtime/workspace-layout/frames/runtime-layout-client', () => ({
      subscribeRuntimeLayout: (
        _target: unknown,
        _params: unknown,
        cb: (frame: WorkspaceLayoutChangeFrame) => void
      ) => {
        onFrame = cb
        return { close: () => {} }
      }
    }))

    try {
      const { createTestStore } = await import('../testing/app-store-test-fixture')
      const { installLayoutFrameApplyCheck } =
        await import('@/runtime/workspace-layout/testing/workspace-layout-frame-apply-check.test-fixture')
      const { openWorkspaceLayoutFrameSync } =
        await import('@/runtime/workspace-layout/frames/workspace-layout-frame-sync')

      const store = createTestStore()
      store.setState({
        tabsByWorktree: { [KEY_A]: [], [KEY_B]: [] },
        unifiedTabsByWorktree: { [KEY_A]: [], [KEY_B]: [] },
        groupsByWorktree: { [KEY_A]: [], [KEY_B]: [] }
      })

      const check = installLayoutFrameApplyCheck()
      const sync = openWorkspaceLayoutFrameSync(store)
      try {
        sync.start()
        const v0 = sync.cacheVersion()
        onFrame!({
          type: 'snapshot',
          epoch: 'e1',
          seq: 1,
          workspaces: [
            { key: KEY_A, layout: makeLayout(KEY_A, 'tab-a', LEAF_A, 'A0') },
            { key: KEY_B, layout: makeLayout(KEY_B, 'tab-b', LEAF_B, 'B0') }
          ]
        })
        await Promise.resolve()
        const v1 = sync.cacheVersion()
        expect(v1).toBe(v0 + 1)

        // Queue several frames in one tick before the microtask flush.
        onFrame!({
          type: 'records',
          epoch: 'e1',
          seq: 2,
          workspaces: [
            {
              change: 'records',
              key: KEY_A,
              paneTrees: {
                set: [
                  {
                    tabId: 'tab-a',
                    root: { type: 'leaf', leafId: LEAF_A },
                    panes: [{ leafId: LEAF_A, liveTitle: '✳ Claude Code' }]
                  }
                ]
              }
            }
          ]
        })
        onFrame!({
          type: 'records',
          epoch: 'e1',
          seq: 3,
          workspaces: [
            {
              change: 'records',
              key: KEY_B,
              bindings: { set: [{ leafId: LEAF_B, ptyId: 'pty-tab-b-next', ptyGeneration: 2 }] }
            }
          ]
        })
        onFrame!({
          type: 'removed',
          key: KEY_C
        })
        await Promise.resolve()

        expect(sync.cacheVersion()).toBe(v1 + 2)
        expect(check.failures).toEqual([])
        expect(store.getState().tabsByWorktree[KEY_A]?.[0]?.title).toBe('✳ Claude Code')
        expect(store.getState().terminalLayoutsByTabId['tab-b']?.ptyIdsByLeafId?.[LEAF_B]).toBe(
          'pty-tab-b-next'
        )
      } finally {
        sync.close()
        check.uninstall()
      }
    } finally {
      vi.doUnmock('@/runtime/workspace-layout/frames/runtime-layout-client')
      vi.resetModules()
      if (prevOracle === undefined) {
        delete process.env.ORCA_LAYOUT_CACHE_ORACLE
      } else {
        process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
      }
    }
  })
})
