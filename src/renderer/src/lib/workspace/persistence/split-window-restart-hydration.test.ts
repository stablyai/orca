import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../../../shared/window-ownership/window-group-claims'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { windowViewSaveForMain } from '../../../../../main/persistence/window-save-view'
import { projectWindowSessionForRead } from '../../../../../main/runtime/window-ownership/window-view/window-view-session-read-projection'
import {
  fenceWindowSessionStateSave,
  fenceWindowViewRecord
} from '../../../../../main/runtime/window-ownership/window-view/window-view-save-fence'
import { createTestStore } from '../../../store/testing/app-store-test-fixture'
import { makeTab } from '../../../store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '../../../store/slices/worktrees/worktree.test-fixture'
import { forgetWindowLayoutCopies, withMainOwnedView } from './main-owned-session-saves'
import { buildWorkspaceSessionPayload } from './workspace-session'

const REPO_ID = 'repo-local'
const WORKTREE_ID = `${REPO_ID}::/work/split-restart`
const MAIN_GROUP = '10000000-0000-4000-8000-000000000001'
const POP_GROUP = '10000000-0000-4000-8000-000000000002'

function seedRestartedWindowStore() {
  const store = createTestStore()
  store.setState({
    repos: [
      {
        id: REPO_ID,
        path: '/work/split-restart',
        displayName: 'split-restart',
        badgeColor: '#000',
        addedAt: 1
      }
    ],
    worktreesByRepo: {
      [REPO_ID]: [
        makeWorktree({
          id: WORKTREE_ID,
          repoId: REPO_ID,
          path: '/work/split-restart'
        })
      ]
    },
    hydrationSucceeded: true
  })
  return store
}

describe('popped-out tab window restart hydration and checkpoint', () => {
  it('preserves parked terminal scrollback and browser pages through read projection, hydration, and shutdown checkpoint', () => {
    const mainTermId = 'term-main'
    const poppedTermId = 'term-popped'
    const mainLeafId = 'leaf-main'
    const poppedLeafId = 'leaf-popped'
    const mainBrowserId = 'bw-main'
    const poppedBrowserId = 'bw-popped'
    const wsIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WORKTREE_ID)
    const ownerOf = () => MAIN_WINDOW_KEY
    const shareOf = (
      windowKey: string,
      ws: ReturnType<typeof workspaceIdentityOf>
    ): WorkspaceShare => {
      if (ws !== wsIdentity) {
        return { kind: 'none' }
      }
      if (windowKey === MAIN_WINDOW_KEY) {
        return { kind: 'groups', groupIds: new Set([MAIN_GROUP]) }
      }
      if (windowKey === 'win-tab') {
        return { kind: 'groups', groupIds: new Set([POP_GROUP]) }
      }
      return { kind: 'none' }
    }

    const stored: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      activeRepoId: REPO_ID,
      activeWorktreeId: WORKTREE_ID,
      activeTabId: mainTermId,
      tabsByWorktree: {
        [WORKTREE_ID]: [
          makeTab({ id: mainTermId, worktreeId: WORKTREE_ID, ptyId: null, sortOrder: 0 }),
          makeTab({ id: poppedTermId, worktreeId: WORKTREE_ID, ptyId: null, sortOrder: 1 })
        ]
      },
      terminalLayoutsByTabId: {
        [mainTermId]: {
          root: { type: 'leaf', leafId: mainLeafId },
          activeLeafId: mainLeafId,
          expandedLeafId: null
        },
        [poppedTermId]: {
          root: { type: 'leaf', leafId: poppedLeafId },
          activeLeafId: poppedLeafId,
          expandedLeafId: null
        }
      },
      localOnlyScrollbackByTabId: {
        [mainTermId]: { [mainLeafId]: 'main parked output' },
        [poppedTermId]: { [poppedLeafId]: 'popped parked output' }
      },
      browserTabsByWorktree: {
        [WORKTREE_ID]: [
          {
            id: mainBrowserId,
            worktreeId: WORKTREE_ID,
            url: 'https://example.invalid/main',
            title: 'Main Browser',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 100,
            activePageId: 'page-main-1',
            pageIds: ['page-main-1']
          },
          {
            id: poppedBrowserId,
            worktreeId: WORKTREE_ID,
            url: 'https://example.invalid/pop-1',
            title: 'Popped Browser',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 101,
            activePageId: 'page-pop-1',
            pageIds: ['page-pop-1', 'page-pop-2']
          }
        ]
      },
      browserPagesByWorkspace: {
        [mainBrowserId]: [
          {
            id: 'page-main-1',
            workspaceId: mainBrowserId,
            worktreeId: WORKTREE_ID,
            url: 'https://example.invalid/main',
            title: 'Main Page',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 100
          }
        ],
        [poppedBrowserId]: [
          {
            id: 'page-pop-1',
            workspaceId: poppedBrowserId,
            worktreeId: WORKTREE_ID,
            url: 'https://example.invalid/pop-1',
            title: 'Pop Page 1',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 101
          },
          {
            id: 'page-pop-2',
            workspaceId: poppedBrowserId,
            worktreeId: WORKTREE_ID,
            url: 'https://example.invalid/pop-2',
            title: 'Pop Page 2',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 102
          }
        ]
      },
      unifiedTabs: {
        [WORKTREE_ID]: [
          {
            id: mainTermId,
            entityId: mainTermId,
            worktreeId: WORKTREE_ID,
            groupId: MAIN_GROUP,
            contentType: 'terminal',
            label: 'main-term',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 100,
            lastFocusedAt: 100
          },
          {
            id: 'utab-browser-main',
            entityId: mainBrowserId,
            worktreeId: WORKTREE_ID,
            groupId: MAIN_GROUP,
            contentType: 'browser',
            label: 'Main Browser',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: 100,
            lastFocusedAt: 100
          },
          {
            id: poppedTermId,
            entityId: poppedTermId,
            worktreeId: WORKTREE_ID,
            groupId: POP_GROUP,
            contentType: 'terminal',
            label: 'popped-term',
            customLabel: null,
            color: null,
            sortOrder: 2,
            createdAt: 101,
            lastFocusedAt: 101
          },
          {
            id: 'utab-browser-pop',
            entityId: poppedBrowserId,
            worktreeId: WORKTREE_ID,
            groupId: POP_GROUP,
            contentType: 'browser',
            label: 'Popped Browser',
            customLabel: null,
            color: null,
            sortOrder: 3,
            createdAt: 101,
            lastFocusedAt: 101
          }
        ]
      },
      tabGroups: {
        [WORKTREE_ID]: [
          {
            id: MAIN_GROUP,
            worktreeId: WORKTREE_ID,
            activeTabId: mainTermId,
            tabOrder: [mainTermId, 'utab-browser-main'],
            recentTabIds: []
          },
          {
            id: POP_GROUP,
            worktreeId: WORKTREE_ID,
            activeTabId: poppedTermId,
            tabOrder: [poppedTermId, 'utab-browser-pop'],
            recentTabIds: []
          }
        ]
      }
    }

    // 1. Tab window restarts: read projection -> real hydration -> real checkpoint payload -> save fence.
    const tabRead = projectWindowSessionForRead(
      stored,
      LOCAL_EXECUTION_HOST_ID,
      'win-tab',
      ownerOf,
      true,
      undefined,
      shareOf
    )
    expect(tabRead.tabsByWorktree[WORKTREE_ID]?.map((tab) => tab.id)).toEqual([poppedTermId])
    expect(tabRead.browserTabsByWorktree?.[WORKTREE_ID]?.map((tab) => tab.id)).toEqual([
      poppedBrowserId
    ])

    const tabStore = seedRestartedWindowStore()
    tabStore.getState().hydrateWorkspaceSession(tabRead)
    tabStore.getState().hydrateBrowserSession(tabRead)

    expect(tabStore.getState().localOnlyScrollbackByTabId).toEqual({
      [poppedTermId]: { [poppedLeafId]: 'popped parked output' }
    })
    expect(tabStore.getState().browserPagesByWorkspace[poppedBrowserId]?.map((p) => p.id)).toEqual([
      'page-pop-1',
      'page-pop-2'
    ])

    const tabCheckpointPayload = buildWorkspaceSessionPayload(tabStore.getState())
    forgetWindowLayoutCopies()
    const tabSave = withMainOwnedView({
      state: tabCheckpointPayload,
      hostId: LOCAL_EXECUTION_HOST_ID
    })
    const fencedTabState = fenceWindowSessionStateSave({
      stored,
      incoming: tabSave.state,
      hostId: LOCAL_EXECUTION_HOST_ID,
      senderWindowKey: 'win-tab',
      ownerOf,
      hasSecondaryClaims: true,
      shareOf
    }).state
    const fencedTabView = fenceWindowViewRecord(
      stored,
      tabSave.view,
      LOCAL_EXECUTION_HOST_ID,
      'win-tab',
      ownerOf,
      true,
      shareOf
    )
    const afterTabCheckpoint = windowViewSaveForMain(
      stored,
      fencedTabState,
      LOCAL_EXECUTION_HOST_ID,
      fencedTabView
    )

    expect(afterTabCheckpoint.localOnlyScrollbackByTabId).toEqual({
      [mainTermId]: { [mainLeafId]: 'main parked output' },
      [poppedTermId]: { [poppedLeafId]: 'popped parked output' }
    })
    expect(afterTabCheckpoint.browserPagesByWorkspace?.[poppedBrowserId]?.map((p) => p.id)).toEqual(
      ['page-pop-1', 'page-pop-2']
    )
    expect(afterTabCheckpoint.browserPagesByWorkspace?.[mainBrowserId]?.map((p) => p.id)).toEqual([
      'page-main-1'
    ])

    // 2. Main window restarts: read projection -> real hydration -> real checkpoint payload -> save fence.
    const mainRead = projectWindowSessionForRead(
      afterTabCheckpoint,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true,
      undefined,
      shareOf
    )
    expect(mainRead.tabsByWorktree[WORKTREE_ID]?.map((tab) => tab.id)).toEqual([mainTermId])
    expect(mainRead.browserTabsByWorktree?.[WORKTREE_ID]?.map((tab) => tab.id)).toEqual([
      mainBrowserId
    ])

    const mainStore = seedRestartedWindowStore()
    mainStore.getState().hydrateWorkspaceSession(mainRead)
    mainStore.getState().hydrateBrowserSession(mainRead)

    const mainCheckpointPayload = buildWorkspaceSessionPayload(mainStore.getState())
    forgetWindowLayoutCopies()
    const mainSave = withMainOwnedView({
      state: mainCheckpointPayload,
      hostId: LOCAL_EXECUTION_HOST_ID
    })
    const fencedMainState = fenceWindowSessionStateSave({
      stored: afterTabCheckpoint,
      incoming: mainSave.state,
      hostId: LOCAL_EXECUTION_HOST_ID,
      senderWindowKey: MAIN_WINDOW_KEY,
      ownerOf,
      hasSecondaryClaims: true,
      shareOf
    }).state
    const fencedMainView = fenceWindowViewRecord(
      afterTabCheckpoint,
      mainSave.view,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true,
      shareOf
    )
    const afterMainCheckpoint = windowViewSaveForMain(
      afterTabCheckpoint,
      fencedMainState,
      LOCAL_EXECUTION_HOST_ID,
      fencedMainView
    )

    expect(afterMainCheckpoint.localOnlyScrollbackByTabId).toEqual({
      [mainTermId]: { [mainLeafId]: 'main parked output' },
      [poppedTermId]: { [poppedLeafId]: 'popped parked output' }
    })
    expect(
      afterMainCheckpoint.browserPagesByWorkspace?.[poppedBrowserId]?.map((p) => p.id)
    ).toEqual(['page-pop-1', 'page-pop-2'])
    expect(afterMainCheckpoint.browserPagesByWorkspace?.[mainBrowserId]?.map((p) => p.id)).toEqual([
      'page-main-1'
    ])
  })
})
