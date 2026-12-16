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
  const rect = { x: 0, y: 0, width: 100, height: 24 }
  return {
    id,
    browserPageId: PAGE_ID,
    comment,
    intent: 'fix',
    priority: 'important',
    createdAt: '2026-12-11T00:00:00.000Z',
    payload: {
      page: {
        sanitizedUrl: 'https://example.com',
        title: 'Example',
        viewportWidth: 1280,
        viewportHeight: 800,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        capturedAt: '2026-12-11T00:00:00.000Z'
      },
      target: {
        tagName: 'button',
        selector: 'button.save',
        textSnippet: 'Save',
        htmlSnippet: '<button class="save">Save</button>',
        attributes: {},
        accessibility: {
          role: 'button',
          accessibleName: 'Save',
          ariaLabel: null,
          ariaLabelledBy: null
        },
        rectViewport: rect,
        rectPage: rect,
        computedStyles: {
          display: 'inline-block',
          position: 'static',
          width: '100px',
          height: '24px',
          margin: '0px',
          padding: '0px',
          color: 'rgb(0, 0, 0)',
          backgroundColor: 'rgb(255, 255, 255)',
          border: '0px none',
          borderRadius: '0px',
          fontFamily: 'sans-serif',
          fontSize: '14px',
          fontWeight: '400',
          lineHeight: '20px',
          textAlign: 'left',
          zIndex: 'auto'
        }
      },
      nearbyText: [],
      ancestorPath: [],
      screenshot: null
    }
  }
}

/** Main takes each patch before the window sends its next one. */
const patchTaken = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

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
  const partial: Partial<AppState> = {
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
          path: '/srv/ws-1',
          head: 'abc123',
          branch: 'refs/heads/main',
          isBare: false,
          isMainWorktree: false,
          displayName: 'ws-1',
          comment: '',
          linkedIssue: null,
          linkedLinearIssue: null,
          linkedPR: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0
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
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies every AppState field read by createPureClientDesktopOverlaySync
  return partial as AppState
}

function annotationsOf(patch: PureClientDesktopOverlayPatch): unknown {
  const page = patch.browserPagesSet?.[BROWSER_TAB_ID]?.[0]
  return page && 'annotations' in page ? page.annotations : undefined
}

describe('createPureClientDesktopOverlaySync', () => {
  it('syncs and flushes annotation-only and handle-only browser overlay changes', async () => {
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
    await patchTaken()
    overlaySync.sync(afterSyncEdit)
    expect(patches).toHaveLength(2)
    expect(annotationsOf(patches[1])).toEqual([note1])

    // Only browserAnnotationsByPageId changes before flush(): flush() must send it.
    const note2 = makeAnnotation('ann-1', 'updated note')
    const afterFlushEdit: AppState = {
      ...afterSyncEdit,
      browserAnnotationsByPageId: { [PAGE_ID]: [note2] }
    }
    await patchTaken()
    overlaySync.flush(afterFlushEdit)
    expect(patches).toHaveLength(3)
    expect(annotationsOf(patches[2])).toEqual([note2])

    // Only remoteBrowserPageHandlesByPageId changes: sync() must remove the now host-backed tab.
    const afterHandleChange: AppState = {
      ...afterFlushEdit,
      remoteBrowserPageHandlesByPageId: {
        [PAGE_ID]: { environmentId: ENV_ID, remotePageId: 'remote-1' }
      }
    }
    await patchTaken()
    overlaySync.sync(afterHandleChange)
    expect(patches).toHaveLength(4)
    expect(patches[3].browserPagesRemove).toEqual([BROWSER_TAB_ID])
  })

  it('keeps a stand-in page built from the server shell out of the overlay until it shows something', async () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 0,
      sendPatch: (_envId, patch) => {
        patches.push(patch)
      }
    })
    const base = makeBaseState()
    const standIn: BrowserPage = {
      ...base.browserPagesByWorkspace[BROWSER_TAB_ID]![0]!,
      url: 'about:blank',
      title: '',
      shellFallbackUrl: 'about:blank'
    }
    const restored: AppState = {
      ...base,
      browserPagesByWorkspace: { [BROWSER_TAB_ID]: [standIn] }
    }
    const touchesTab = (patch: PureClientDesktopOverlayPatch) =>
      Boolean(patch.browserPagesSet?.[BROWSER_TAB_ID]) ||
      Boolean(patch.browserPagesRemove?.includes(BROWSER_TAB_ID)) ||
      Boolean(patch.browserTabMetaRemove?.includes(BROWSER_TAB_ID))

    // Startup's forced flush: the overlay keeps whatever it saved for this tab.
    overlaySync.sync(restored, true)
    expect(patches.some(touchesTab)).toBe(false)

    // Navigating makes it a real page: saved, without the in-memory marker.
    const navigated: AppState = {
      ...restored,
      browserPagesByWorkspace: {
        [BROWSER_TAB_ID]: [{ ...standIn, url: 'https://new.example/', title: 'New' }]
      }
    }
    await patchTaken()
    overlaySync.sync(navigated)
    const saved = patches.at(-1)?.browserPagesSet?.[BROWSER_TAB_ID]?.[0]
    expect(saved?.url).toBe('https://new.example/')
    expect(saved).not.toHaveProperty('shellFallbackUrl')
  })

  it('saves a blank page the user opened', () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 0,
      sendPatch: (_envId, patch) => {
        patches.push(patch)
      }
    })
    const base = makeBaseState()
    const blank: BrowserPage = {
      ...base.browserPagesByWorkspace[BROWSER_TAB_ID]![0]!,
      url: 'about:blank',
      title: ''
    }
    overlaySync.sync({ ...base, browserPagesByWorkspace: { [BROWSER_TAB_ID]: [blank] } }, true)
    expect(patches[0]?.browserPagesSet?.[BROWSER_TAB_ID]?.[0]?.url).toBe('about:blank')
  })

  it('saves the other pages of a tab whose stand-in is held, and asks main to keep its saved page', () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 0,
      sendPatch: (_envId, patch) => {
        patches.push(patch)
      }
    })
    const base = makeBaseState()
    const first = base.browserPagesByWorkspace[BROWSER_TAB_ID]![0]!
    const standIn: BrowserPage = { ...first, url: 'about:blank', shellFallbackUrl: 'about:blank' }
    const added: BrowserPage = { ...first, id: 'page-2', url: 'https://added.example/' }
    overlaySync.sync(
      { ...base, browserPagesByWorkspace: { [BROWSER_TAB_ID]: [standIn, added] } },
      true
    )
    const patch = patches.find((p) => p.browserPagesSet?.[BROWSER_TAB_ID])
    expect(patch?.browserPagesSet?.[BROWSER_TAB_ID]?.map((p) => p.id)).toEqual([PAGE_ID, 'page-2'])
    expect(patch?.browserPagesKeepSaved).toEqual({ [BROWSER_TAB_ID]: [PAGE_ID] })
  })

  it('sends a tab left with only its stand-in after its saved pages close', async () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 0,
      sendPatch: (_envId, patch) => {
        patches.push(patch)
      }
    })
    const base = makeBaseState()
    const first = base.browserPagesByWorkspace[BROWSER_TAB_ID]![0]!
    const standIn: BrowserPage = { ...first, url: 'about:blank', shellFallbackUrl: 'about:blank' }
    const added: BrowserPage = { ...first, id: 'page-2', url: 'https://added.example/' }
    overlaySync.sync(
      { ...base, browserPagesByWorkspace: { [BROWSER_TAB_ID]: [standIn, added] } },
      true
    )
    await patchTaken()
    overlaySync.sync({ ...base, browserPagesByWorkspace: { [BROWSER_TAB_ID]: [standIn] } })
    const last = patches.at(-1)
    expect(last?.browserPagesSet?.[BROWSER_TAB_ID]?.map((p) => p.id)).toEqual([PAGE_ID])
    expect(last?.browserPagesKeepSaved).toEqual({ [BROWSER_TAB_ID]: [PAGE_ID] })
  })

  it('saves the profile of a tab that still shows only its stand-in', () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 0,
      sendPatch: (_envId, patch) => {
        patches.push(patch)
      }
    })
    const base = makeBaseState()
    const first = base.browserPagesByWorkspace[BROWSER_TAB_ID]![0]!
    const standIn: BrowserPage = { ...first, url: 'about:blank', shellFallbackUrl: 'about:blank' }
    overlaySync.sync(
      {
        ...base,
        browserTabsByWorktree: {
          [WORKTREE_ID]: [
            {
              id: BROWSER_TAB_ID,
              worktreeId: WORKTREE_ID,
              url: 'about:blank',
              title: '',
              loading: false,
              faviconUrl: null,
              canGoBack: false,
              canGoForward: false,
              loadError: null,
              createdAt: 1,
              sessionProfileId: 'personal'
            }
          ]
        },
        browserPagesByWorkspace: { [BROWSER_TAB_ID]: [standIn] }
      },
      true
    )
    const patch = patches.find((p) => p.browserTabMetaSet?.[BROWSER_TAB_ID])
    expect(patch?.browserTabMetaSet?.[BROWSER_TAB_ID]).toEqual({ sessionProfileId: 'personal' })
    // The stand-in page itself still stays out.
    expect(patches.some((p) => p.browserPagesSet?.[BROWSER_TAB_ID])).toBe(false)
  })

  it('settles only once main took what this window sent, resending a patch it refused', async () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    let take = false
    const overlaySync = createPureClientDesktopOverlaySync(ENV_ID, {
      debounceMs: 60_000,
      sendPatch: (_envId, patch) => {
        patches.push(patch)
        return Promise.resolve(take)
      }
    })
    const base = makeBaseState()
    // The debounced change goes out now, and main refuses it.
    overlaySync.sync(base)
    expect(await overlaySync.settle(base)).toBe(false)
    expect(patches[0]?.browserPagesSet?.[BROWSER_TAB_ID]).toBeDefined()

    take = true
    expect(await overlaySync.settle(base)).toBe(true)
    expect(patches.at(-1)?.browserPagesSet?.[BROWSER_TAB_ID]).toBeDefined()
    overlaySync.dispose()
  })
})
