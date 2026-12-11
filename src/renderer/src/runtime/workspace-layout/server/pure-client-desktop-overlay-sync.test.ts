import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BrowserPageAnnotation } from '../../../../../shared/browser/element-grab/browser-grab-types'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { PureClientDesktopOverlayPatch } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { AppState } from '@/store/types'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'

const ENV_ID = 'env-overlay-sync'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const REPO_ID = 'repo-remote'
const WORKTREE_ID = `${REPO_ID}::/srv/ws-1`
const BROWSER_TAB_ID = 'browser-tab-1'
const PAGE_ID = 'page-1'

function makeAnnotation(id: string, comment: string): BrowserPageAnnotation {
  return {
    id,
    browserPageId: PAGE_ID,
    comment,
    intent: 'fix',
    priority: 'important',
    createdAt: '2026-12-11T00:00:00.000Z',
    payload: {
      kind: 'element',
      page: {
        sanitizedUrl: 'https://example.com',
        title: 'Example',
        viewportWidth: 1280,
        viewportHeight: 800,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        capturedAt: '2026-12-11T00:00:00.000Z'
      }
    } as unknown as BrowserPageAnnotation['payload']
  }
}

function makeBaseState(): AppState {
  const page: BrowserPage = {
    id: PAGE_ID,
    workspaceId: BROWSER_TAB_ID,
    worktreeId: WORKTREE_ID,
    url: 'https://example.com',
    title: 'Example',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    browserRuntimeEnvironmentId: null
  }
  return {
    repos: [
      {
        id: REPO_ID,
        path: '/srv/repo',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: HOST_ID
      }
    ],
    worktreesByRepo: {
      [REPO_ID]: [
        {
          id: WORKTREE_ID,
          repoId: REPO_ID,
          hostId: HOST_ID,
          path: '/srv/ws-1'
        }
      ]
    },
    detectedWorktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    openFiles: [],
    editorDrafts: {},
    browserTabsByWorktree: {},
    browserPagesByWorkspace: { [BROWSER_TAB_ID]: [page] },
    remoteBrowserPageHandlesByPageId: {},
    browserAnnotationsByPageId: {}
  } as unknown as AppState
}

function annotationsOf(patch: PureClientDesktopOverlayPatch): BrowserPageAnnotation[] | undefined {
  const page = patch.browserPagesSet?.[BROWSER_TAB_ID]?.[0] as
    | (BrowserPage & { annotations?: BrowserPageAnnotation[] })
    | undefined
  return page?.annotations
}

describe('createPureClientDesktopOverlaySync', () => {
  it('syncs and flushes annotation-only and handle-only browser overlay changes', () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 0,
      sendPatch: (_envId, patch) => {
        patches.push(patch)
      }
    })

    const initial = makeBaseState()
    overlaySync.sync(initial, true)
    expect(patches).toHaveLength(1)
    expect(annotationsOf(patches[0])).toBeUndefined()

    // Only browserAnnotationsByPageId changes: sync() must not return early.
    const note1 = makeAnnotation('ann-1', 'first note')
    const afterSyncEdit: AppState = {
      ...initial,
      browserAnnotationsByPageId: { [PAGE_ID]: [note1] }
    }
    overlaySync.sync(afterSyncEdit)
    expect(patches).toHaveLength(2)
    expect(annotationsOf(patches[1])).toEqual([note1])

    // Only browserAnnotationsByPageId changes before flush(): flush() must send it.
    const note2 = makeAnnotation('ann-1', 'updated note')
    const afterFlushEdit: AppState = {
      ...afterSyncEdit,
      browserAnnotationsByPageId: { [PAGE_ID]: [note2] }
    }
    overlaySync.flush(afterFlushEdit)
    expect(patches).toHaveLength(3)
    expect(annotationsOf(patches[2])).toEqual([note2])

    // Only remoteBrowserPageHandlesByPageId changes: sync() must remove the now host-backed tab.
    const afterHandleChange: AppState = {
      ...afterFlushEdit,
      remoteBrowserPageHandlesByPageId: {
        [PAGE_ID]: {
          remotePageId: 'remote-1'
        } as AppState['remoteBrowserPageHandlesByPageId'][string]
      }
    }
    overlaySync.sync(afterHandleChange)
    expect(patches).toHaveLength(4)
    expect(patches[3].browserPagesRemove).toEqual([BROWSER_TAB_ID])
  })
})
