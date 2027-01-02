import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { validateDesktopSettingsUpdate } from '#shared/desktop-settings/desktop-settings-update-schema'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { HOST_OWNED_SETTING_KEYS, settingScope } from '#shared/settings/host-owned-settings'
import {
  PORTABLE_SETTING_KEYS,
  portableSettingName
} from '#shared/settings/settings-file/portable-settings'
import type { DesktopLayoutView } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { TabGroup, TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { getGeneralPaneSearchEntries } from '@/components/settings/general/general-search'
import { matchesSettingsSearch } from '@/components/settings/search/settings-search'
import { holdDrawnTabs } from '../intents/layout-owner-drawn-tab-holds'
import { provideServerLayoutApplyRoutes } from './server-layout-apply-routes'
import {
  handleServerLayoutReply,
  serverLayoutApplyFor,
  type ServerMoveDrawnTabs
} from './server-layout-apply'
import {
  applyPairedLocalTabTargetAfterReply,
  capturePairedLocalSplitLayoutFromState,
  movePairedLocalFrameTabToGroup,
  pairedLocalSplitLayoutStore,
  projectPairedServerLayoutWithLocalSplits,
  resetPairedLocalSplitLayoutStateForTests
} from './paired-local-split-layout-controller'
import {
  peekPairedLocalPendingTabGroups,
  setPairedLocalSplitLayoutHostSupported
} from './paired-local-split-layout-pending'

const ENV = 'env-paired-1'
const HOST = toRuntimeExecutionHostId(ENV)
const WS = 'repo-1::/Users/dev/app'
const cleanups: (() => void)[] = []

beforeEach(() => {
  setPairedLocalSplitLayoutHostSupported(ENV, true)
})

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

function makeSplit(first: string, second: string, ratio = 0.5): TabGroupLayoutNode {
  return {
    type: 'split',
    direction: 'horizontal',
    ratio,
    first: { type: 'leaf', groupId: first },
    second: { type: 'leaf', groupId: second }
  }
}

function makeServerLayout(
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
        kind: 'editor' as const,
        entityId: id,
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

function registerRoute(serverLayout: PublishedWorkspaceLayout): void {
  cleanups.push(
    provideServerLayoutApplyRoutes(ENV, () => ({
      environmentId: ENV,
      serverTabId: (id) => (serverLayout.tabs.some((tab) => tab.id === id) ? id : null),
      desktopTabId: (id) => id,
      redraw: () => {},
      holdsEmptyGroups: true,
      guardsDrawnGroupRatios: true,
      movesTabsToWorkspaces: true,
      supportsExplicitEditorLifecycleTargets: true,
      serverLayout: () => serverLayout
    }))
  )
}

describe('keepPairedSplitLayoutSeparate settings contract and search', () => {
  it('defaults to false, validates as boolean, stays device-local, and is searchable', () => {
    const defaults = getDefaultSettings('/home/dev')
    expect(defaults.keepPairedSplitLayoutSeparate).toBe(false)
    expect(PORTABLE_SETTING_KEYS).toContain('keepPairedSplitLayoutSeparate')
    expect(portableSettingName('keepPairedSplitLayoutSeparate')).toBe(
      'tab.separatePairedSplitLayout'
    )
    expect(HOST_OWNED_SETTING_KEYS).not.toContain('keepPairedSplitLayoutSeparate')
    expect(settingScope('keepPairedSplitLayoutSeparate')).toBe('this-computer')

    expect(validateDesktopSettingsUpdate({ keepPairedSplitLayoutSeparate: true })).toEqual({
      keepPairedSplitLayoutSeparate: true
    })
    expect(validateDesktopSettingsUpdate({ keepPairedSplitLayoutSeparate: false })).toEqual({
      keepPairedSplitLayoutSeparate: false
    })
    expect(() => validateDesktopSettingsUpdate({ keepPairedSplitLayoutSeparate: 'yes' })).toThrow(
      /Invalid settings update/
    )

    const entries = getGeneralPaneSearchEntries()
    for (const query of ['split layout', 'paired', 'separate', 'tab groups']) {
      expect(matchesSettingsSearch(query, entries), `search "${query}"`).toBe(true)
    }
  })
})

describe('serverLayoutApplyFor outbound gating', () => {
  it('preserves default shared split routing when setting is false', () => {
    const remote = makeServerLayout(
      [
        { id: 'r1', tabIds: ['t1', 't2'] },
        { id: 'r2', tabIds: ['t3'] }
      ],
      makeSplit('r1', 'r2')
    )
    registerRoute(remote)

    const drawn = {
      settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: false }
    }
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        { type: 'splitGroup', tabId: 't2', besideGroupId: 'r1', direction: 'right' },
        drawn
      )
    ).not.toBeNull()
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        { type: 'moveTab', tabId: 't2', toGroupId: 'r2', index: 0 },
        drawn
      )
    ).not.toBeNull()
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        {
          type: 'setGroupRatios',
          ratios: [
            { path: '', ratio: 0.3, split: { direction: 'horizontal', first: 'r1', second: 'r2' } }
          ]
        },
        drawn
      )
    ).not.toBeNull()
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        {
          type: 'createEmptyGroup',
          groupId: 'r3',
          split: { besideGroupId: 'r2', direction: 'right' }
        },
        drawn
      )
    ).not.toBeNull()
    expect(
      serverLayoutApplyFor(ENV, WS, { type: 'closeEmptyGroup', groupId: 'r2' }, drawn)
    ).not.toBeNull()
  })

  it('blocks pure split-layout mutations from reaching paired server when setting is true', () => {
    const remote = makeServerLayout(
      [
        { id: 'r1', tabIds: ['t1', 't2'] },
        { id: 'r2', tabIds: ['t3'] }
      ],
      makeSplit('r1', 'r2')
    )
    registerRoute(remote)

    const drawn = {
      settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true }
    }
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        { type: 'splitGroup', tabId: 't2', besideGroupId: 'r1', direction: 'right' },
        drawn
      )
    ).toBeNull()
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        { type: 'moveTab', tabId: 't2', toGroupId: 'r2', index: 0 },
        drawn
      )
    ).toBeNull()
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        { type: 'moveTabs', toGroupId: 'r1', moves: [{ tabId: 't2', index: 0 }] },
        drawn
      )
    ).toBeNull()
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        {
          type: 'setGroupRatios',
          ratios: [
            { path: '', ratio: 0.3, split: { direction: 'horizontal', first: 'r1', second: 'r2' } }
          ]
        },
        drawn
      )
    ).toBeNull()
    expect(
      serverLayoutApplyFor(
        ENV,
        WS,
        {
          type: 'createEmptyGroup',
          groupId: 'local-g3',
          split: { besideGroupId: 'r2', direction: 'right' }
        },
        drawn
      )
    ).toBeNull()
    expect(
      serverLayoutApplyFor(ENV, WS, { type: 'closeEmptyGroup', groupId: 'local-g3' }, drawn)
    ).toBeNull()
  })

  it('syncs tab opens without clobbering paired server splits and places arriving tab in requested local group', () => {
    const remote = makeServerLayout(
      [
        { id: 'r1', tabIds: ['t1'] },
        { id: 'r2', tabIds: ['t2'] }
      ],
      makeSplit('r1', 'r2')
    )
    registerRoute(remote)

    const drawn = {
      settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true }
    }
    const routed = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openEditorTab',
        tabId: 'tab-new-file',
        fileId: 'file-new',
        contentType: 'editor',
        groupId: 'local-g2',
        index: 0,
        split: { besideGroupId: 'local-g1', direction: 'right' }
      },
      drawn
    )

    expect(routed).not.toBeNull()
    expect(routed?.command.type).toBe('openEditorTab')
    if (routed?.command.type === 'openEditorTab') {
      expect(routed.command.groupId).toBeUndefined()
      expect(routed.command.split).toBeUndefined()
      expect(routed.command.index).toBeUndefined()
    }

    // Seed local 2-way split and project the server frame containing the newly opened tab.
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [
        { id: 'local-g1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] },
        { id: 'local-g2', tabIds: ['t2'], activeTabId: 't2', recentTabIds: ['t2'] }
      ],
      groupLayout: makeSplit('local-g1', 'local-g2', 0.3),
      activeGroupId: 'local-g1',
      updatedAt: 100
    })

    const nextRemote = makeServerLayout(
      [
        { id: 'r1', tabIds: ['t1', 'tab-new-file'] },
        { id: 'r2', tabIds: ['t2'] }
      ],
      remote.groupLayout
    )
    const projected = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: drawn.settings,
        groupsByWorktree: {
          [WS]: [
            { id: 'local-g1', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1'] },
            { id: 'local-g2', worktreeId: WS, activeTabId: 't2', tabOrder: ['t2'] }
          ]
        },
        activeGroupIdByWorktree: { [WS]: 'local-g1' }
      },
      nextRemote,
      emptyView()
    )
    expect(projected.layout.groups).toEqual([
      { id: 'local-g1', tabIds: ['t1'] },
      { id: 'local-g2', tabIds: ['tab-new-file', 't2'] }
    ])
    expect(projected.layout.groupLayout).toEqual(makeSplit('local-g1', 'local-g2', 0.3))

    // Non-split tab mutations still reach the paired server cleanly.
    const renamed = serverLayoutApplyFor(
      ENV,
      WS,
      { type: 'renameTab', tabId: 't1', kind: 'custom', title: 'Pinned Note' },
      drawn
    )
    expect(renamed).not.toBeNull()
    expect(renamed?.command).toMatchObject({ type: 'renameTab', tabId: 't1', title: 'Pinned Note' })
  })

  it('strips server split placement for browser, room, moveTabToWorkspace, and movePaneToNewTab while preserving closes', () => {
    const remote = makeServerLayout(
      [
        { id: 'r1', tabIds: ['t1', 'browser-own'] },
        { id: 'r2', tabIds: ['t2'] }
      ],
      makeSplit('r1', 'r2')
    )
    registerRoute(remote)

    const drawn: ServerMoveDrawnTabs = {
      settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true },
      browserTabsByWorktree: {
        [WS]: [
          {
            id: 'browser-own',
            worktreeId: WS,
            title: 'Docs',
            url: 'https://example.com',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1,
            activePageId: 'p-1',
            clientHost: { browserHostClientId: 'client-1', desktopOnly: true, savedAt: 1 }
          }
        ]
      }
    }

    const openBrowser = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openBrowserTab',
        tabId: 'tab-browser-new',
        browserTabId: 'tab-browser-new',
        pageId: 'page-new',
        profileId: null,
        sessionPartition: null,
        groupId: 'local-g2',
        afterTabId: 't1',
        index: 1,
        split: { besideGroupId: 'local-g1', direction: 'right' },
        clientHost: { browserHostClientId: 'client-1', desktopOnly: true, savedAt: 1 }
      },
      drawn
    )
    expect(openBrowser?.command.type).toBe('openBrowserTab')
    if (openBrowser?.command.type === 'openBrowserTab') {
      expect(openBrowser.command.groupId).toBeUndefined()
      expect(openBrowser.command.split).toBeUndefined()
      expect(openBrowser.command.afterTabId).toBeUndefined()
      expect(openBrowser.command.index).toBeUndefined()
    }
    expect(peekPairedLocalPendingTabGroups(ENV, WS)?.get('tab-browser-new')).toEqual({
      groupId: 'local-g2',
      afterTabId: 't1',
      index: 1
    })

    const openRoom = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'openRoomTab',
        tabId: 'tab-room-1',
        botGroupId: 'bot-group-1',
        groupId: 'local-g2',
        afterTabId: 't1',
        index: 0,
        split: { besideGroupId: 'local-g1', direction: 'down' }
      },
      drawn
    )
    expect(openRoom?.command.type).toBe('openRoomTab')
    if (openRoom?.command.type === 'openRoomTab') {
      expect(openRoom.command.groupId).toBe('r1')
      expect(openRoom.command.split).toBeUndefined()
      expect(openRoom.command.afterTabId).toBeUndefined()
      expect(openRoom.command.index).toBeUndefined()
    }

    const detached = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'movePaneToNewTab',
        tabId: 't2',
        leafId: 'leaf-2',
        groupId: 'local-only-group',
        index: 0,
        windowDetach: { ptyId: 'pty-1' }
      },
      drawn
    )
    expect(detached).not.toBeNull()
    expect(detached?.command.type).toBe('movePaneToNewTab')
    if (detached?.command.type === 'movePaneToNewTab') {
      expect(detached.command.groupId).toBe('r2')
      expect(detached.command.index).toBeUndefined()
    }
    handleServerLayoutReply(
      detached!,
      'movePaneToNewTab',
      { ok: true, result: { tabId: 'tab-detached-new' } },
      { apply: () => {}, asToday: () => {} }
    )
    expect(peekPairedLocalPendingTabGroups(ENV, WS)?.get('tab-detached-new')).toEqual({
      groupId: 'local-only-group',
      index: 0
    })

    const closed = serverLayoutApplyFor(
      ENV,
      WS,
      { type: 'closeTabs', tabIds: ['browser-own'] },
      drawn
    )
    expect(closed?.command).toEqual({ type: 'closeTabs', tabIds: ['browser-own'] })
  })
})

describe('held tabs and detach relocation', () => {
  it('preserves local split groups containing held unpublished tabs across intervening remote frames', () => {
    const splitTree = makeSplit('g-a', 'g-staged', 0.55)
    const drawnGroups: TabGroup[] = [
      { id: 'g-a', worktreeId: WS, activeTabId: 't-a', tabOrder: ['t-a'] },
      { id: 'g-staged', worktreeId: WS, activeTabId: 'p-staged', tabOrder: ['p-staged'] }
    ]
    capturePairedLocalSplitLayoutFromState(ENV, WS, {
      groupsByWorktree: { [WS]: drawnGroups },
      layoutByWorktree: { [WS]: splitTree },
      activeGroupIdByWorktree: { [WS]: 'g-staged' }
    })

    // Stage browser tab P in g-staged via drawn tab hold before server publishes P.
    const releaseHold = holdDrawnTabs([{ workspace: WS, ids: ['p-staged'] }])
    cleanups.push(releaseHold)

    const stateWhileHeld = {
      settings: { keepPairedSplitLayoutSeparate: true },
      groupsByWorktree: { [WS]: drawnGroups },
      layoutByWorktree: { [WS]: splitTree },
      activeGroupIdByWorktree: { [WS]: 'g-staged' }
    }

    // Intervening remote frame omits P: group g-staged and splitTree must NOT collapse.
    const interveningRemote = makeServerLayout([{ id: 'r1', tabIds: ['t-a'] }], {
      type: 'leaf',
      groupId: 'r1'
    })
    const duringHold = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      stateWhileHeld,
      interveningRemote,
      emptyView()
    )
    expect(duringHold.layout.groups.map((g) => g.id)).toEqual(['g-a', 'g-staged'])
    expect(duringHold.layout.groupLayout).toEqual(splitTree)
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => g.id)).toEqual([
      'g-a',
      'g-staged'
    ])

    // When P finally arrives on a remote frame and hold releases, P lands in g-staged.
    const arrivalRemote = makeServerLayout([{ id: 'r1', tabIds: ['t-a', 'p-staged'] }], {
      type: 'leaf',
      groupId: 'r1'
    })
    const onArrival = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      stateWhileHeld,
      arrivalRemote,
      emptyView()
    )
    releaseHold()
    expect(onArrival.layout.groups).toEqual([
      { id: 'g-a', tabIds: ['t-a'] },
      { id: 'g-staged', tabIds: ['p-staged'] }
    ])
    expect(onArrival.layout.groupLayout).toEqual(splitTree)

    // Once a held tab is cancelled (not held and omitted by remote), the emptied group collapses.
    const afterCancel = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: { keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [WS]: [drawnGroups[0]!] },
        activeGroupIdByWorktree: { [WS]: 'g-a' }
      },
      interveningRemote,
      emptyView()
    )
    expect(afterCancel.layout.groups).toEqual([{ id: 'g-a', tabIds: ['t-a'] }])
  })

  it('relocates detached pane tab to requested local target group after answering frame drew it in active group', () => {
    const splitTree = makeSplit('g-a', 'g-b', 0.5)
    const localGroups: TabGroup[] = [
      { id: 'g-a', worktreeId: WS, activeTabId: 't-src', tabOrder: ['t-src'] },
      { id: 'g-b', worktreeId: WS, activeTabId: 't-other', tabOrder: ['t-other'] }
    ]
    capturePairedLocalSplitLayoutFromState(ENV, WS, {
      groupsByWorktree: { [WS]: localGroups },
      layoutByWorktree: { [WS]: splitTree },
      activeGroupIdByWorktree: { [WS]: 'g-a' }
    })

    const serverBefore = makeServerLayout([{ id: 'r1', tabIds: ['t-src', 't-other'] }], {
      type: 'leaf',
      groupId: 'r1'
    })
    const movedLocally: { tabId: string; groupId: string; index?: number }[] = []
    let redrawCount = 0
    cleanups.push(
      provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
        worktreeId === WS
          ? {
              environmentId: ENV,
              serverTabId: (id) => id,
              desktopTabId: (id) => id,
              redraw: () => {
                redrawCount += 1
              },
              serverLayout: () => serverBefore,
              moveLocalTabToGroup: (tabId, groupId, index) => {
                movedLocally.push({ tabId, groupId, index })
                return true
              }
            }
          : null
      )
    )

    // User detaches a pane from t-src targeting g-b while g-a is active.
    const detachApply = serverLayoutApplyFor(
      ENV,
      WS,
      {
        type: 'movePaneToNewTab',
        tabId: 't-src',
        leafId: 'leaf-2',
        groupId: 'g-b',
        index: 0,
        windowDetach: { ptyId: 'pty-1' }
      },
      { settings: { activeRuntimeEnvironmentId: null, keepPairedSplitLayoutSeparate: true } }
    )
    expect(detachApply).not.toBeNull()

    // Answering frame arrives BEFORE handleServerLayoutReply and initially projects t-detached into active g-a.
    const answeringRemote = makeServerLayout(
      [{ id: 'r1', tabIds: ['t-src', 't-other', 't-detached'] }],
      { type: 'leaf', groupId: 'r1' }
    )
    const beforeReply = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: { keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: { [WS]: localGroups },
        layoutByWorktree: { [WS]: splitTree },
        activeGroupIdByWorktree: { [WS]: 'g-a' }
      },
      answeringRemote,
      emptyView()
    )
    expect(beforeReply.layout.groups).toEqual([
      { id: 'g-a', tabIds: ['t-src', 't-detached'] },
      { id: 'g-b', tabIds: ['t-other'] }
    ])

    // Reply handler runs after the answering frame and must relocate t-detached to g-b.
    handleServerLayoutReply(
      detachApply!,
      'movePaneToNewTab',
      { ok: true, result: { tabId: 't-detached' } },
      { apply: () => {}, asToday: () => {} }
    )
    expect(movedLocally).toEqual([{ tabId: 't-detached', groupId: 'g-b', index: 0 }])
    expect(redrawCount).toBe(0)
    expect(
      pairedLocalSplitLayoutStore.get(HOST, WS)?.groups.map((g) => ({ id: g.id, tabIds: g.tabIds }))
    ).toEqual([
      { id: 'g-a', tabIds: ['t-src'] },
      { id: 'g-b', tabIds: ['t-detached', 't-other'] }
    ])
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.activeGroupId).toBe('g-b')

    // Subsequent incoming remote frame keeps t-detached in g-b.
    const nextRemote = makeServerLayout(
      [{ id: 'r1', tabIds: ['t-src', 't-other', 't-detached'] }],
      { type: 'leaf', groupId: 'r1' }
    )
    const afterNextFrame = projectPairedServerLayoutWithLocalSplits(
      ENV,
      WS,
      {
        settings: { keepPairedSplitLayoutSeparate: true },
        groupsByWorktree: {
          [WS]: [
            { id: 'g-a', worktreeId: WS, activeTabId: 't-src', tabOrder: ['t-src'] },
            {
              id: 'g-b',
              worktreeId: WS,
              activeTabId: 't-detached',
              tabOrder: ['t-detached', 't-other']
            }
          ]
        },
        layoutByWorktree: { [WS]: splitTree },
        activeGroupIdByWorktree: { [WS]: 'g-b' }
      },
      nextRemote,
      emptyView()
    )
    expect(afterNextFrame.layout.groups).toEqual([
      { id: 'g-a', tabIds: ['t-src'] },
      { id: 'g-b', tabIds: ['t-detached', 't-other'] }
    ])
  })

  it('scopes fallback same-group reorder to worktreeId when two workspaces share a group ID', () => {
    const groupsByWorktree: Record<string, TabGroup[]> = {
      'ws-a': [{ id: 'g', worktreeId: 'ws-a', activeTabId: 'a', tabOrder: ['a'] }],
      'ws-b': [{ id: 'g', worktreeId: 'ws-b', activeTabId: 'new', tabOrder: ['b', 'new'] }]
    }
    const reorderCalls: { groupId: string; order: string[]; worktreeId?: string }[] = []
    const state = {
      groupsByWorktree,
      moveUnifiedTabToGroup: () => false,
      reorderUnifiedTabs: (
        groupId: string,
        orderedTabIds: string[],
        opts?: { worktreeId?: string; recordInteraction?: boolean; layoutOwnerHandled?: boolean }
      ) => {
        reorderCalls.push({ groupId, order: orderedTabIds, worktreeId: opts?.worktreeId })
        const keys = opts?.worktreeId ? [opts.worktreeId] : Object.keys(groupsByWorktree)
        for (const key of keys) {
          const group = groupsByWorktree[key]?.find((candidate) => candidate.id === groupId)
          if (group) {
            group.tabOrder = orderedTabIds
            return
          }
        }
      }
    }

    expect(movePairedLocalFrameTabToGroup(state, 'ws-b', 'new', 'g', 0)).toBe(true)
    expect(reorderCalls).toEqual([{ groupId: 'g', order: ['new', 'b'], worktreeId: 'ws-b' }])
    expect(groupsByWorktree['ws-a']![0]!.tabOrder).toEqual(['a'])
    expect(groupsByWorktree['ws-b']![0]!.tabOrder).toEqual(['new', 'b'])
  })

  it('supports activate: false in applyPairedLocalTabTargetAfterReply for already-drawn and pending tabs', () => {
    const splitTree = makeSplit('g-a', 'g-b', 0.5)
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [
        { id: 'g-a', tabIds: ['t1', 't-new'], activeTabId: 't1', recentTabIds: ['t1'] },
        { id: 'g-b', tabIds: ['t-other'], activeTabId: 't-other', recentTabIds: ['t-other'] }
      ],
      groupLayout: splitTree,
      activeGroupId: 'g-a',
      updatedAt: 100
    })

    const moveCalls: { tabId: string; groupId: string; index?: number; activate?: boolean }[] = []
    let redrawCount = 0
    const relocated = applyPairedLocalTabTargetAfterReply({
      environmentId: ENV,
      worktreeId: WS,
      tabId: 't-new',
      targetGroupId: 'g-b',
      activate: false,
      moveLocalTabToGroup: (tabId, groupId, index, activate) => {
        moveCalls.push({ tabId, groupId, index, activate })
        return false
      },
      redraw: () => {
        redrawCount += 1
      }
    })
    expect(relocated).toBe(true)
    expect(moveCalls).toEqual([
      { tabId: 't-new', groupId: 'g-b', index: undefined, activate: false }
    ])
    expect(redrawCount).toBe(1)
    const saved = pairedLocalSplitLayoutStore.get(HOST, WS)
    expect(saved?.activeGroupId).toBe('g-a')
    expect(saved?.groups).toEqual([
      { id: 'g-a', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] },
      { id: 'g-b', tabIds: ['t-other', 't-new'], activeTabId: 't-other', recentTabIds: ['t-other'] }
    ])

    // When tab is not yet projected, returns false and records pending preference for next frame.
    const pending = applyPairedLocalTabTargetAfterReply({
      environmentId: ENV,
      worktreeId: WS,
      tabId: 't-not-yet-drawn',
      targetGroupId: 'g-b',
      activate: false
    })
    expect(pending).toBe(false)
    expect(peekPairedLocalPendingTabGroups(ENV, WS)?.get('t-not-yet-drawn')?.groupId).toBe('g-b')
  })

  it('keeps saved and rendered order consistent when non-activating reply targets an already-present group without index', () => {
    const splitTree = makeSplit('g-a', 'g-b', 0.5)
    pairedLocalSplitLayoutStore.set(HOST, WS, {
      groups: [
        { id: 'g-a', tabIds: ['t0'], activeTabId: 't0', recentTabIds: ['t0'] },
        { id: 'g-b', tabIds: ['old', 'first', 'second'], activeTabId: 'old', recentTabIds: ['old'] }
      ],
      groupLayout: splitTree,
      activeGroupId: 'g-a',
      updatedAt: 100
    })

    const groupsByWorktree: Record<string, TabGroup[]> = {
      [WS]: [
        { id: 'g-a', worktreeId: WS, activeTabId: 't0', tabOrder: ['t0'] },
        { id: 'g-b', worktreeId: WS, activeTabId: 'old', tabOrder: ['old', 'first', 'second'] }
      ]
    }
    const storeSlice = {
      groupsByWorktree,
      moveUnifiedTabToGroup: () => false,
      reorderUnifiedTabs: (groupId: string, orderedTabIds: string[]) => {
        const group = groupsByWorktree[WS]!.find((candidate) => candidate.id === groupId)
        if (group) {
          group.tabOrder = orderedTabIds
        }
      }
    }
    let redrawCount = 0
    const relocated = applyPairedLocalTabTargetAfterReply({
      environmentId: ENV,
      worktreeId: WS,
      tabId: 'first',
      targetGroupId: 'g-b',
      activate: false,
      moveLocalTabToGroup: (tabId, groupId, index, activate) =>
        movePairedLocalFrameTabToGroup(storeSlice, WS, tabId, groupId, index, activate),
      redraw: () => {
        redrawCount += 1
      }
    })
    expect(relocated).toBe(true)
    expect(redrawCount).toBe(0)
    expect(groupsByWorktree[WS]![1]!.tabOrder).toEqual(['old', 'first', 'second'])
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups[1]?.tabIds).toEqual([
      'old',
      'first',
      'second'
    ])

    // Explicit targetIndex still reorders both saved and rendered orders identically.
    applyPairedLocalTabTargetAfterReply({
      environmentId: ENV,
      worktreeId: WS,
      tabId: 'first',
      targetGroupId: 'g-b',
      targetIndex: 2,
      activate: false,
      moveLocalTabToGroup: (tabId, groupId, index, activate) =>
        movePairedLocalFrameTabToGroup(storeSlice, WS, tabId, groupId, index, activate),
      redraw: () => {
        redrawCount += 1
      }
    })
    expect(groupsByWorktree[WS]![1]!.tabOrder).toEqual(['old', 'second', 'first'])
    expect(pairedLocalSplitLayoutStore.get(HOST, WS)?.groups[1]?.tabIds).toEqual([
      'old',
      'second',
      'first'
    ])
  })
})
