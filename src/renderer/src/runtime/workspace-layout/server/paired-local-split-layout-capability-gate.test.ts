import { afterEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { DesktopLayoutView } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import {
  LAYOUT_EDITOR_LIFECYCLE_TARGETS_CAPABILITY,
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_MOVE_TAB_TO_WORKSPACE_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '#shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { provideServerLayoutApplyRoutes } from './server-layout-apply-routes'
import { serverLayoutApplyFor } from './server-layout-apply'
import {
  createServerLayoutApplyRoute,
  createServerStreamReconciler,
  syncPairedHostSeparateSplitSupportForEnvironment
} from './server-layout-stream-policy'
import {
  capturePairedLocalSplitLayoutFromState,
  forgetPairedLocalSplitLayoutHost,
  pairedLocalSplitLayoutStore,
  projectPairedServerLayoutWithLocalSplits,
  resetPairedLocalSplitLayoutStateForTests
} from './paired-local-split-layout-controller'
import { createPairedSeparateLayoutObserver } from './paired-local-split-layout-observer'
import {
  isPairedLocalSplitLayoutHostSupported,
  setPairedLocalSplitLayoutHostSupported
} from './paired-local-split-layout-pending'
import { runtimeEnvironment } from './testing/server-layout-frames.test-fixture'

const ENV = 'env-older-host'
const HOST = toRuntimeExecutionHostId(ENV)
const WS = 'repo-1::/Users/dev/app'
const WS_DEST = 'repo-1::/Users/dev/app-dest'
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const stop of cleanups.splice(0)) {
    stop()
  }
  resetPairedLocalSplitLayoutStateForTests()
})

function emptyView(): DesktopLayoutView {
  return {
    activeRepoId: null,
    activeWorktreeId: WS,
    activeTabId: null,
    activeTabIdByWorktree: {},
    activeGroupIdByWorktree: {},
    activeFileIdByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    activeTabTypeByWorktree: {},
    markdownFrontmatterVisible: {},
    groups: {},
    lastFocusedAt: {},
    panes: {},
    editorDrafts: {}
  }
}

function makeLayout(
  groups: { id: string; tabIds: string[] }[],
  groupLayout?: TabGroupLayoutNode
): PublishedWorkspaceLayout {
  return {
    worktreeId: WS,
    groups,
    ...(groupLayout ? { groupLayout } : {}),
    tabs: groups.flatMap((group) =>
      group.tabIds.map((id, index) => ({
        id,
        kind: 'editor',
        entityId: `${id}.ts`,
        executionHostId: HOST,
        createdAt: 100 + index,
        customTitle: null,
        color: null
      }))
    ),
    editorFiles: [],
    browserTabs: []
  }
}

function makeRoute(serverPublished: PublishedWorkspaceLayout, capabilities: readonly string[]) {
  return createServerLayoutApplyRoute({
    environmentId: ENV,
    worktreeId: WS,
    translator: {
      serverTabId: (_ws, id) => id,
      desktopTabId: (_ws, id) => id,
      serverLayout: () => serverPublished
    },
    redraw: () => {},
    capabilities
  })
}

describe('paired local split layout host capability gate', () => {
  it('propagates layout.editorLifecycleTargets.v1 onto ServerLayoutApplyRoute', () => {
    const published = makeLayout([{ id: 'r1', tabIds: ['t1'] }])
    const olderRoute = makeRoute(published, [
      LAYOUT_INTENTS_RUNTIME_CAPABILITY,
      LAYOUT_REMOTE_CLIENT_CAPABILITY
    ])
    const capableRoute = makeRoute(published, [
      LAYOUT_INTENTS_RUNTIME_CAPABILITY,
      LAYOUT_REMOTE_CLIENT_CAPABILITY,
      LAYOUT_EDITOR_LIFECYCLE_TARGETS_CAPABILITY
    ])
    expect(olderRoute.supportsExplicitEditorLifecycleTargets).toBe(false)
    expect(capableRoute.supportsExplicitEditorLifecycleTargets).toBe(true)
  })

  it('fails closed on older paired servers lacking layout.editorLifecycleTargets.v1', () => {
    const serverPublished = makeLayout(
      [
        { id: 'r1', tabIds: ['t1'] },
        { id: 'r2', tabIds: ['t2'] }
      ],
      {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'r1' },
        second: { type: 'leaf', groupId: 'r2' }
      }
    )

    const olderRoute = makeRoute(serverPublished, [
      LAYOUT_INTENTS_RUNTIME_CAPABILITY,
      LAYOUT_REMOTE_CLIENT_CAPABILITY,
      LAYOUT_MOVE_TAB_TO_WORKSPACE_CAPABILITY
    ])
    cleanups.push(provideServerLayoutApplyRoutes(ENV, () => olderRoute))

    const settings = { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true }

    // openEditorTab keeps original groupId/split and does NOT inject reuseTabId/replacePreviewTabId.
    const editorRouted = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openEditorTab',
        tabId: 'tab-new',
        fileId: 'file-new.ts',
        contentType: 'editor',
        groupId: 'r2',
        split: { besideGroupId: 'r1', direction: 'right' },
        preview: true
      },
      { settings }
    )
    expect(editorRouted?.command.type).toBe('openEditorTab')
    if (editorRouted?.command.type === 'openEditorTab') {
      expect(editorRouted.command.groupId).toBe('r2')
      expect(editorRouted.command.split).toEqual({ besideGroupId: 'r1', direction: 'right' })
      expect(editorRouted.command.reuseTabId).toBeUndefined()
      expect(editorRouted.command.replacePreviewTabId).toBeUndefined()
    }

    // openBrowserTab and moveTabToWorkspace keep server placement intact on older hosts.
    const browserRouted = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openBrowserTab',
        tabId: 'b-new',
        browserTabId: 'b-new',
        pageId: 'p-new',
        profileId: null,
        sessionPartition: null,
        groupId: 'r2',
        split: { besideGroupId: 'r1', direction: 'right' },
        clientHost: { browserHostClientId: 'client-1', savedAt: 100, desktopOnly: true }
      },
      { settings }
    )
    expect(browserRouted?.command.type).toBe('openBrowserTab')
    if (browserRouted?.command.type === 'openBrowserTab') {
      expect(browserRouted.command.groupId).toBe('r2')
      expect(browserRouted.command.split).toEqual({ besideGroupId: 'r1', direction: 'right' })
    }

    const moveWorkspaceRouted = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'moveTabToWorkspace',
        toWorkspace: WS_DEST,
        groupId: 'dest-g1',
        splitSide: 'right',
        tabs: [{ tabId: 't1', newTabId: 't1-moved', newEntityId: 't1.ts' }]
      },
      { settings }
    )
    expect(moveWorkspaceRouted?.command.type).toBe('moveTabToWorkspace')
    if (moveWorkspaceRouted?.command.type === 'moveTabToWorkspace') {
      expect(moveWorkspaceRouted.command.groupId).toBe('dest-g1')
      expect(moveWorkspaceRouted.command.splitSide).toBe('right')
    }

    // Split/move commands route normally to the older host instead of being suppressed locally.
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        { type: 'splitGroup', tabId: 't1', besideGroupId: 'r1', direction: 'right' },
        { settings }
      )?.command.type
    ).toBe('splitGroup')
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        { type: 'moveTab', tabId: 't1', toGroupId: 'r2', index: 0 },
        { settings }
      )?.command.type
    ).toBe('moveTab')

    // Frame projection renders the server shared layout directly without reading/overwriting saved splits.
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [
        { id: 'stale-local', tabIds: ['t1', 't2'], activeTabId: 't1', recentTabIds: ['t1'] }
      ],
      groupLayout: { type: 'leaf', groupId: 'stale-local' },
      activeGroupId: 'stale-local',
      updatedAt: 100
    })
    const projected = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings,
        groupsByWorktree: {
          [WS]: [
            { id: 'r1', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1'] },
            { id: 'r2', worktreeId: WS, activeTabId: 't2', tabOrder: ['t2'] }
          ]
        },
        activeGroupIdByWorktree: { [WS]: 'r1' }
      },
      serverPublished,
      emptyView()
    )
    expect(projected.layout.groups).toEqual([
      { id: 'r1', tabIds: ['t1'] },
      { id: 'r2', tabIds: ['t2'] }
    ])

    // Capture on older host does NOT overwrite saved splits.
    capturePairedLocalSplitLayoutFromState(ENV, WS, {
      groupsByWorktree: {
        [WS]: [{ id: 'r1', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1', 't2'] }]
      },
      activeGroupIdByWorktree: { [WS]: 'r1' }
    })
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.id)).toEqual([
      'stale-local'
    ])

    // Toggling the setting ON while connected to an older host does NOT enable separate mode.
    let enabledCalls = 0
    const observer = createPairedSeparateLayoutObserver({
      environmentId: ENV,
      initialSeparate: false,
      isLive: () => true,
      getGated: () => new Set([WS]),
      isApplyingFrame: () => false,
      onEnabled: () => {
        enabledCalls += 1
      },
      onDisabled: () => {}
    })
    const baseState = {
      groupsByWorktree: {
        [WS]: [{ id: 'r1', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1'] }]
      },
      activeGroupIdByWorktree: { [WS]: 'r1' }
    }
    observer.onStoreChange(
      { ...baseState, settings: { keepPairedSplitLayoutSeparate: true } },
      { ...baseState, settings: { keepPairedSplitLayoutSeparate: false } }
    )
    expect(observer.isSeparate()).toBe(false)
    expect(enabledCalls).toBe(0)
  })

  it('enables separate split layouts on host upgrade and fails closed again on downgrade or forget', () => {
    const serverPublished = makeLayout([{ id: 'r1', tabIds: ['t1', 't2'] }], {
      type: 'leaf',
      groupId: 'r1'
    })
    const env = runtimeEnvironment(ENV, 'rt-1', 1)
    let activeCapabilities: readonly string[] = [
      LAYOUT_INTENTS_RUNTIME_CAPABILITY,
      LAYOUT_REMOTE_CLIENT_CAPABILITY
    ]
    cleanups.push(
      provideServerLayoutApplyRoutes(ENV, () => makeRoute(serverPublished, activeCapabilities))
    )

    let enabledCalls = 0
    let disabledCalls = 0
    const observer = createPairedSeparateLayoutObserver({
      environmentId: ENV,
      initialSeparate: false,
      isLive: () => true,
      getGated: () => new Set([WS]),
      isApplyingFrame: () => false,
      onEnabled: () => {
        enabledCalls += 1
      },
      onDisabled: () => {
        disabledCalls += 1
      }
    })
    const settings = { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true }
    const displayedState = {
      settings,
      groupsByWorktree: {
        [WS]: [
          { id: 'local-g1', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1'] },
          { id: 'local-g2', worktreeId: WS, activeTabId: 't2', tabOrder: ['t2'] }
        ]
      },
      activeGroupIdByWorktree: { [WS]: 'local-g1' }
    }

    const reconciler = createServerStreamReconciler(
      () => new Map(),
      () => ({ close: () => new Set() }),
      () => {}
    )
    cleanups.push(() => reconciler.closeAll())

    // 1. Initial connection to older server: stays disabled.
    const olderStatuses = new Map<string, RuntimeEnvironmentStatus>([
      [
        ENV,
        {
          checkedAt: 1,
          status: {
            runtimeId: 'rt-1',
            rendererGraphEpoch: 0,
            graphStatus: 'ready',
            authoritativeWindowId: null,
            liveTabCount: 0,
            liveLeafCount: 0,
            capabilities: [...activeCapabilities]
          }
        }
      ]
    ])
    reconciler.reconcile([env], olderStatuses)
    observer.onStoreChange(displayedState, displayedState)
    expect(isPairedLocalSplitLayoutHostSupported(ENV)).toBe(false)
    expect(observer.isSeparate()).toBe(false)

    // 2. Host upgrades to advertise layout.editorLifecycleTargets.v1: enables cleanly.
    activeCapabilities = [
      LAYOUT_INTENTS_RUNTIME_CAPABILITY,
      LAYOUT_REMOTE_CLIENT_CAPABILITY,
      LAYOUT_EDITOR_LIFECYCLE_TARGETS_CAPABILITY
    ]
    const upgradedStatuses = new Map<string, RuntimeEnvironmentStatus>([
      [
        ENV,
        {
          checkedAt: 2,
          status: {
            runtimeId: 'rt-2',
            rendererGraphEpoch: 0,
            graphStatus: 'ready',
            authoritativeWindowId: null,
            liveTabCount: 0,
            liveLeafCount: 0,
            capabilities: [...activeCapabilities]
          }
        }
      ]
    ])
    reconciler.reconcile([env], upgradedStatuses)
    observer.onStoreChange(displayedState, displayedState)
    expect(isPairedLocalSplitLayoutHostSupported(ENV)).toBe(true)
    expect(observer.isSeparate()).toBe(true)
    expect(enabledCalls).toBe(1)
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.id)).toEqual([
      'local-g1',
      'local-g2'
    ])

    // Upgraded host strips groupId and sends explicit reuseTabId/replacePreviewTabId, suppressing splitGroup.
    const editorOnUpgraded = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openEditorTab',
        tabId: 'tab-new',
        fileId: 'file-new.ts',
        contentType: 'editor',
        groupId: 'local-g2',
        preview: true
      },
      displayedState
    )
    expect(editorOnUpgraded?.command.type).toBe('openEditorTab')
    if (editorOnUpgraded?.command.type === 'openEditorTab') {
      expect(editorOnUpgraded.command.groupId).toBeUndefined()
      expect(editorOnUpgraded.command.reuseTabId).toBeNull()
      expect(editorOnUpgraded.command.replacePreviewTabId).toBeNull()
    }
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        { type: 'splitGroup', tabId: 't1', besideGroupId: 'local-g1', direction: 'right' },
        displayedState
      )
    ).toBeNull()

    // 3. Host downgrades (loses capability): disables cleanly and notifies onDisabled.
    activeCapabilities = [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY]
    reconciler.reconcile([env], olderStatuses)
    observer.onStoreChange(displayedState, displayedState)
    expect(isPairedLocalSplitLayoutHostSupported(ENV)).toBe(false)
    expect(observer.isSeparate()).toBe(false)
    expect(disabledCalls).toBe(1)
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        { type: 'splitGroup', tabId: 't1', besideGroupId: 'local-g1', direction: 'right' },
        displayedState
      )?.command.type
    ).toBe('splitGroup')

    // 4. Revoked/retired host status or forgetting the host clears support cleanly.
    setPairedLocalSplitLayoutHostSupported(ENV, true)
    expect(isPairedLocalSplitLayoutHostSupported(ENV)).toBe(true)
    syncPairedHostSeparateSplitSupportForEnvironment(ENV, {
      checkedAt: 3,
      status: upgradedStatuses.get(ENV)!.status,
      snapshot: {
        environmentId: ENV,
        pairingRevision: 1,
        sequence: 3,
        checkedAt: 3,
        status: upgradedStatuses.get(ENV)!.status,
        verification: 'verified',
        transport: 'disconnected',
        retired: true
      }
    })
    expect(isPairedLocalSplitLayoutHostSupported(ENV)).toBe(false)

    setPairedLocalSplitLayoutHostSupported(ENV, true)
    forgetPairedLocalSplitLayoutHost(ENV)
    expect(isPairedLocalSplitLayoutHostSupported(ENV)).toBe(false)
  })
})
