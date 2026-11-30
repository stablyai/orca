// Switch-off windows must never subscribe to or apply layout frames; main's frame stream is off by default.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  LAYOUT_OWNER_ENV,
  LAYOUT_OWNER_GLOBAL,
  LAYOUT_OWNER_RESOLVED_ENV,
  type LayoutOwnerStartupScope
} from '../../../../../shared/workspace-layout/layout-owner-startup'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { createTestStore } from '../../../store/testing/app-store-test-fixture'
import { makeWorktree } from '../../../store/slices/worktrees/worktree.test-fixture'

const REPO_ID = 'repo-1'
const WORKTREE_ID = `${REPO_ID}::/work/w1`
const FRAME_TAB_ID = 'tab-from-layout-frame'
const FRAME_LEAF_ID = '11111111-1111-4111-8111-111111111111'

const SNAPSHOT_LAYOUT: PublishedWorkspaceLayout = {
  worktreeId: WORKTREE_ID,
  groups: [{ id: 'grp-1', tabIds: [FRAME_TAB_ID] }],
  groupLayout: { type: 'leaf', groupId: 'grp-1' },
  tabs: [
    {
      id: FRAME_TAB_ID,
      kind: 'terminal',
      entityId: FRAME_TAB_ID,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      createdAt: 1,
      customTitle: 'From Frame',
      color: null,
      terminal: {
        root: { type: 'leaf', leafId: FRAME_LEAF_ID },
        panes: [{ leafId: FRAME_LEAF_ID, title: 'From Frame' }]
      }
    }
  ],
  editorFiles: [],
  browserTabs: []
}

const originalOwnerEnv = process.env[LAYOUT_OWNER_ENV]
const originalResolvedEnv = process.env[LAYOUT_OWNER_RESOLVED_ENV]
const startupScope: LayoutOwnerStartupScope = globalThis
const originalGlobalOwner = startupScope[LAYOUT_OWNER_GLOBAL]

function restoreLayoutOwnerEnv(): void {
  if (originalOwnerEnv === undefined) {
    delete process.env[LAYOUT_OWNER_ENV]
  } else {
    process.env[LAYOUT_OWNER_ENV] = originalOwnerEnv
  }
  if (originalResolvedEnv === undefined) {
    delete process.env[LAYOUT_OWNER_RESOLVED_ENV]
  } else {
    process.env[LAYOUT_OWNER_RESOLVED_ENV] = originalResolvedEnv
  }
  if (originalGlobalOwner === undefined) {
    delete startupScope[LAYOUT_OWNER_GLOBAL]
  } else {
    startupScope[LAYOUT_OWNER_GLOBAL] = originalGlobalOwner
  }
}

async function runRealStartupReconcile(owner: 'window' | 'main') {
  vi.resetModules()
  delete startupScope[LAYOUT_OWNER_GLOBAL]
  process.env[LAYOUT_OWNER_RESOLVED_ENV] = owner
  process.env[LAYOUT_OWNER_ENV] = owner

  const store = createTestStore()
  store.setState({
    repos: [
      {
        id: REPO_ID,
        path: '/work/repo',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0
      }
    ],
    worktreesByRepo: {
      [REPO_ID]: [makeWorktree({ id: WORKTREE_ID, repoId: REPO_ID, path: '/work/w1' })]
    },
    activeWorktreeId: WORKTREE_ID,
    tabsByWorktree: { [WORKTREE_ID]: [] },
    unifiedTabsByWorktree: { [WORKTREE_ID]: [] }
  })
  vi.doMock('@/store/index', () => ({ useAppStore: store }))

  const subscribedMethods: string[] = []
  vi.stubGlobal('window', {
    api: {
      runtime: {
        subscribe: async (
          request: { method: string; params?: unknown },
          onResponse: (response: RuntimeRpcResponse<unknown>) => void
        ) => {
          subscribedMethods.push(request.method)
          if (request.method === 'layout.subscribe') {
            onResponse({
              id: 'sub-1',
              ok: true,
              result: {
                type: 'snapshot',
                subscriptionId: 'layout-local-1',
                epoch: 'epoch-1',
                seq: 1,
                workspaces: [{ key: WORKTREE_ID, layout: SNAPSHOT_LAYOUT }]
              },
              _meta: { runtimeId: 'local' }
            })
          }
          return { unsubscribe: () => {} }
        }
      }
    }
  })

  const { observeLayoutFrameApply } =
    await import('../testing/workspace-layout-frame-apply-observer')
  let appliedCount = 0
  observeLayoutFrameApply(() => {
    appliedCount += 1
  })

  try {
    if (owner === 'main') {
      const { preloadRendererLayoutOwner } = await import('../renderer-layout-owner-slot')
      await preloadRendererLayoutOwner()
    }
    const { reconcileHydratedWorkspaceTabModels } =
      await import('../../../app-shell/startup/reconcile-hydrated-workspace-tab-models')
    reconcileHydratedWorkspaceTabModels({ tabsByWorktree: { [WORKTREE_ID]: [] } }, () => {})
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    return {
      subscribedMethods,
      appliedCount,
      tabIds: (store.getState().tabsByWorktree[WORKTREE_ID] ?? []).map((tab) => tab.id)
    }
  } finally {
    observeLayoutFrameApply(null)
  }
}

describe('switch-off window frame applier gate', () => {
  afterEach(() => {
    vi.doUnmock('@/store/index')
    vi.unstubAllGlobals()
    vi.resetModules()
    restoreLayoutOwnerEnv()
  })

  it('never subscribes to layout.subscribe or applies layout frames when the switch is off', async () => {
    const result = await runRealStartupReconcile('window')

    expect(result.subscribedMethods).toEqual([])
    expect(result.appliedCount).toBe(0)
    expect(result.tabIds).toEqual([])
  })

  it('subscribes to layout.subscribe and applies frames to the store when the switch is on', async () => {
    const result = await runRealStartupReconcile('main')

    expect(result.subscribedMethods).toContain('layout.subscribe')
    expect(result.appliedCount).toBeGreaterThan(0)
    expect(result.tabIds).toEqual([FRAME_TAB_ID])
  })
})
