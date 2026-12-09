// Older server compatibility (no layout.emptyGroups.v1) and downgrade renderer hydration.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { buildHydratedTabState } from '@/store/slices/tabs/tabs-hydration'
import { NO_HELD_TABS } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { workspaceLayoutFrameBuildPatch } from '../frames/workspace-layout-frame-builds'
import { newGroupSplitOf } from '../commands/layout-owner-new-group-split'
import { provideServerLayoutApplyRoutes } from './server-layout-apply-routes'
import { serverLayoutApplyFor } from './server-layout-apply'

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const ENV_ID = 'env-old-server'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const WS = 'repo-1::/remote/workspace'

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const stop of cleanups.splice(0)) {
    stop()
  }
})

function registerServerRoute(holdsEmptyGroups: boolean) {
  const stop = provideServerLayoutApplyRoutes(ENV_ID, (worktreeId) =>
    worktreeId === WS
      ? {
          environmentId: ENV_ID,
          serverTabId: (id) => (id.startsWith('tab-') ? id : null),
          desktopTabId: (id) => id,
          redraw: () => {},
          holdsEmptyGroups
        }
      : null
  )
  cleanups.push(stop)
}

function remoteRouteState() {
  return {
    repos: [{ id: 'repo-1', executionHostId: HOST_ID }],
    worktreesByRepo: {
      'repo-1': [{ id: WS, repoId: 'repo-1', executionHostId: HOST_ID }]
    },
    detectedWorktreesByRepo: {}
  }
}

describe('older server without layout.emptyGroups.v1', () => {
  it('keeps createEmptyGroup and closeEmptyGroup local instead of sending them to an older server', () => {
    registerServerRoute(false)
    expect(
      serverLayoutApplyFor(ENV_ID, WS, {
        type: 'createEmptyGroup',
        groupId: 'empty-1',
        split: { besideGroupId: 'g-1', direction: 'right' }
      })
    ).toBeNull()
    expect(
      serverLayoutApplyFor(ENV_ID, WS, {
        type: 'closeEmptyGroup',
        groupId: 'empty-1'
      })
    ).toBeNull()
  })

  it('strips sibling local empty groups from newGroupSplitOf so the first open targets a group the older server holds', () => {
    registerServerRoute(false)
    const split = newGroupSplitOf(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial store fixture; the code under test reads only these fields.
      {
        ...remoteRouteState(),
        groupsByWorktree: {
          [WS]: [
            { id: 'g-1', worktreeId: WS, activeTabId: 'tab-1', tabOrder: ['tab-1'] },
            { id: 'empty-1', worktreeId: WS, activeTabId: null, tabOrder: [] },
            { id: 'empty-2', worktreeId: WS, activeTabId: null, tabOrder: [] }
          ]
        },
        layoutByWorktree: {
          [WS]: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', groupId: 'g-1' },
            second: {
              type: 'split',
              direction: 'horizontal',
              ratio: 0.5,
              first: { type: 'leaf', groupId: 'empty-1' },
              second: { type: 'leaf', groupId: 'empty-2' }
            }
          }
        }
      } as never,
      WS,
      'empty-2',
      'tab-new'
    )
    expect(split).toEqual({ split: { besideGroupId: 'g-1', direction: 'right' } })
  })

  it('does not route moveTab to an older server when the target is a local empty chooser group', () => {
    registerServerRoute(false)
    const drawn = {
      groupsByWorktree: {
        [WS]: [
          { id: 'g-1', worktreeId: WS, activeTabId: 'tab-1', tabOrder: ['tab-1', 'tab-2'] },
          { id: 'empty-1', worktreeId: WS, activeTabId: null, tabOrder: [] }
        ]
      },
      unifiedTabsByWorktree: {
        [WS]: [
          { id: 'tab-1', entityId: 'tab-1', groupId: 'g-1', contentType: 'terminal' },
          { id: 'tab-2', entityId: 'tab-2', groupId: 'g-1', contentType: 'terminal' }
        ]
      }
    }
    // The older server does not hold empty-1; sending moveTab { toGroupId: 'empty-1' } fails with group_not_found.
    const routed = serverLayoutApplyFor(
      ENV_ID,
      WS,
      { type: 'moveTab', tabId: 'tab-2', toGroupId: 'empty-1', index: 0, afterTabId: null },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial store fixture; the code under test reads only these fields.
      drawn as never
    )
    expect(routed).toBeNull()
  })

  it('keeps a local split-landing chooser when an older server frame redraws the workspace', () => {
    registerServerRoute(false)
    const state = {
      ...remoteRouteState(),
      activeWorktreeId: WS,
      activeRepoId: 'repo-1',
      activeTabId: 'tab-1',
      tabsByWorktree: {
        [WS]: [
          {
            id: 'tab-1',
            ptyId: 'pty-1',
            worktreeId: WS,
            title: 'Terminal 1',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      terminalLayoutsByTabId: {
        'tab-1': {
          root: { type: 'leaf', leafId: '00000000-0000-4000-8000-000000000001' },
          activeLeafId: '00000000-0000-4000-8000-000000000001',
          expandedLeafId: null
        }
      },
      localOnlyScrollbackByTabId: {},
      unifiedTabsByWorktree: {
        [WS]: [
          {
            id: 'tab-1',
            entityId: 'tab-1',
            worktreeId: WS,
            groupId: 'g-1',
            contentType: 'terminal',
            label: 'Terminal 1',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      groupsByWorktree: {
        [WS]: [
          { id: 'g-1', worktreeId: WS, activeTabId: 'tab-1', tabOrder: ['tab-1'] },
          { id: 'empty-1', worktreeId: WS, activeTabId: null, tabOrder: [] }
        ]
      },
      layoutByWorktree: {
        [WS]: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.5,
          first: { type: 'leaf', groupId: 'g-1' },
          second: { type: 'leaf', groupId: 'empty-1' }
        }
      },
      splitLandingGroupIds: { 'empty-1': WS },
      activeGroupIdByWorktree: { [WS]: 'empty-1' },
      activeTabIdByWorktree: { [WS]: 'tab-1' },
      activeFileIdByWorktree: {},
      activeBrowserTabIdByWorktree: {},
      activeTabTypeByWorktree: { [WS]: 'terminal' },
      openFiles: [],
      editorDrafts: {},
      markdownFrontmatterVisible: {},
      browserTabsByWorktree: {},
      browserPagesByWorkspace: {},
      remoteBrowserPageHandlesByPageId: {}
    }

    // Older server publishes a frame after an unrelated change (e.g. pinning tab-1); it does not hold empty-1.
    const olderServerFrame: PublishedWorkspaceLayout = {
      worktreeId: WS,
      tabs: [
        {
          id: 'tab-1',
          entityId: 'tab-1',
          kind: 'terminal',
          executionHostId: HOST_ID,
          createdAt: 1,
          customTitle: null,
          color: null,
          isPinned: true,
          terminal: {
            defaultTitle: 'Terminal 1',
            root: { type: 'leaf', leafId: '00000000-0000-4000-8000-000000000001' },
            panes: [{ leafId: '00000000-0000-4000-8000-000000000001', ptyId: 'pty-1' }]
          }
        }
      ],
      groups: [{ id: 'g-1', tabIds: ['tab-1'] }],
      groupLayout: { type: 'leaf', groupId: 'g-1' },
      editorFiles: [],
      browserTabs: []
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial store fixture; the code under test reads only these fields.
    const patch = workspaceLayoutFrameBuildPatch(state as never, { [WS]: olderServerFrame }, [WS], {
      keepsTerminalLayout: () => false,
      newRowFields: () => null,
      held: NO_HELD_TABS,
      hidesHosted: 'desktopOnly'
    })
    const groupsAfter = patch.groupsByWorktree?.[WS] ?? state.groupsByWorktree[WS]
    expect(groupsAfter.map((group) => group.id)).toEqual(['g-1', 'empty-1'])
  })

  it('draws another client’s new group from an older server’s frame while a local chooser is kept', () => {
    registerServerRoute(false)
    const state = {
      ...remoteRouteState(),
      activeWorktreeId: WS,
      activeRepoId: 'repo-1',
      activeTabId: 'tab-1',
      tabsByWorktree: {
        [WS]: [
          {
            id: 'tab-1',
            ptyId: 'pty-1',
            worktreeId: WS,
            title: 'Terminal 1',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      terminalLayoutsByTabId: {
        'tab-1': {
          root: { type: 'leaf', leafId: '00000000-0000-4000-8000-000000000001' },
          activeLeafId: '00000000-0000-4000-8000-000000000001',
          expandedLeafId: null
        }
      },
      localOnlyScrollbackByTabId: {},
      unifiedTabsByWorktree: {
        [WS]: [
          {
            id: 'tab-1',
            entityId: 'tab-1',
            worktreeId: WS,
            groupId: 'g-1',
            contentType: 'terminal',
            label: 'Terminal 1',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      groupsByWorktree: {
        [WS]: [
          { id: 'g-1', worktreeId: WS, activeTabId: 'tab-1', tabOrder: ['tab-1'] },
          { id: 'empty-1', worktreeId: WS, activeTabId: null, tabOrder: [] }
        ]
      },
      layoutByWorktree: {
        [WS]: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.5,
          first: { type: 'leaf', groupId: 'g-1' },
          second: { type: 'leaf', groupId: 'empty-1' }
        }
      },
      splitLandingGroupIds: { 'empty-1': WS },
      activeGroupIdByWorktree: { [WS]: 'empty-1' },
      activeTabIdByWorktree: { [WS]: 'tab-1' },
      activeFileIdByWorktree: {},
      activeBrowserTabIdByWorktree: {},
      activeTabTypeByWorktree: { [WS]: 'terminal' },
      openFiles: [],
      editorDrafts: {},
      markdownFrontmatterVisible: {},
      browserTabsByWorktree: {},
      browserPagesByWorkspace: {},
      remoteBrowserPageHandlesByPageId: {}
    }

    // Another client split a new terminal off below: the older server's frame has g-2, never empty-1.
    const olderServerFrame: PublishedWorkspaceLayout = {
      worktreeId: WS,
      tabs: [
        {
          id: 'tab-1',
          entityId: 'tab-1',
          kind: 'terminal',
          executionHostId: HOST_ID,
          createdAt: 1,
          customTitle: null,
          color: null,
          isPinned: true,
          terminal: {
            defaultTitle: 'Terminal 1',
            root: { type: 'leaf', leafId: '00000000-0000-4000-8000-000000000001' },
            panes: [{ leafId: '00000000-0000-4000-8000-000000000001', ptyId: 'pty-1' }]
          }
        },
        {
          id: 'tab-2',
          entityId: 'tab-2',
          kind: 'terminal',
          executionHostId: HOST_ID,
          createdAt: 2,
          customTitle: null,
          color: null,
          terminal: {
            defaultTitle: 'Terminal 2',
            root: { type: 'leaf', leafId: '00000000-0000-4000-8000-000000000002' },
            panes: [{ leafId: '00000000-0000-4000-8000-000000000002', ptyId: 'pty-2' }]
          }
        }
      ],
      groups: [
        { id: 'g-1', tabIds: ['tab-1'] },
        { id: 'g-2', tabIds: ['tab-2'] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'vertical',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'g-1' },
        second: { type: 'leaf', groupId: 'g-2' }
      },
      editorFiles: [],
      browserTabs: []
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial store fixture; the code under test reads only these fields.
    const patch = workspaceLayoutFrameBuildPatch(state as never, { [WS]: olderServerFrame }, [WS], {
      keepsTerminalLayout: () => false,
      newRowFields: () => null,
      held: NO_HELD_TABS,
      hidesHosted: 'desktopOnly'
    })
    const groupsAfter = patch.groupsByWorktree?.[WS] ?? state.groupsByWorktree[WS]
    expect(groupsAfter.map((group) => group.id).toSorted()).toEqual(['empty-1', 'g-1', 'g-2'])
    // The frame's split stays, with the local chooser where it sat beside g-1.
    expect(patch.layoutByWorktree?.[WS]).toEqual({
      type: 'split',
      direction: 'vertical',
      ratio: 0.5,
      first: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'g-1' },
        second: { type: 'leaf', groupId: 'empty-1' }
      },
      second: { type: 'leaf', groupId: 'g-2' }
    })
    expect(patch.tabsByWorktree?.[WS]?.map((tab) => tab.id)).toContain('tab-2')
  })
})

describe('downgrade renderer hydration', () => {
  it('hydrates a saved session cleanly with keepsEmptyGroups=false', () => {
    const session = {
      ...getDefaultWorkspaceSession(),
      unifiedTabs: {
        [WS]: [
          {
            id: 'tab-1',
            entityId: 'tab-1',
            worktreeId: WS,
            groupId: 'g-1',
            contentType: 'terminal' as const,
            label: 'Terminal 1',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      tabGroups: {
        [WS]: [{ id: 'g-1', worktreeId: WS, activeTabId: 'tab-1', tabOrder: ['tab-1'] }]
      },
      tabGroupLayouts: {
        [WS]: { type: 'leaf' as const, groupId: 'g-1' }
      },
      activeGroupIdByWorktree: { [WS]: 'g-1' }
    }
    const hydrated = buildHydratedTabState(session, new Set([WS]), () => false, new Set(), false)
    expect(hydrated.groupsByWorktree[WS]?.map((group) => group.id)).toEqual(['g-1'])
    expect(hydrated.activeGroupIdByWorktree[WS]).toBe('g-1')
  })
})
