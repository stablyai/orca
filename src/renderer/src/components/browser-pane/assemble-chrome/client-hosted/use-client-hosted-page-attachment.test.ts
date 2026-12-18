// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BROWSER_CLIENT_PAGE_RELOCATION_PROTECTED,
  type BrowserClientPageWakeOutcome
} from '../../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import type {
  BrowserLoadError,
  BrowserPage
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  attachBrowserClientPageToViewport,
  installBrowserClientPageRenderer,
  type BrowserClientPageRendererInstallation
} from '../../host-guest/client-pages/browser-client-page-renderer-installation'
import {
  consumeBrowserPageDeferredNavigation,
  deferBrowserPageNavigation
} from '../../navigate/browser-page-deferred-navigation'
import { useBrowserPageReloadActions } from '../../navigate/use-browser-page-reload-actions'
import { useClientHostedPageAttachment } from './use-client-hosted-page-attachment'

// Only the visibility probe is replaced: happy-dom has no layout, so no container ever reads as shown.
vi.mock('../../host-guest/client-pages/browser-client-page-paint-retention', () => ({
  whenBrowserClientPageContainerShown: (_container: HTMLElement, onShown: () => void) => {
    onShown()
    return () => {}
  }
}))

const PAGE_ID = 'page-a'
const STALE_FAILURE: BrowserLoadError = {
  code: -102,
  description: 'ERR_CONNECTION_REFUSED',
  validatedUrl: 'http://localhost:3000/'
}

// Main's side of the wake IPC and the renderer's retained pages, as the pane reaches them.
let wakeReplies: ((outcome: BrowserClientPageWakeOutcome) => void)[] = []
const wakeClientPage = vi.fn(
  () =>
    new Promise<BrowserClientPageWakeOutcome>((resolve) => {
      wakeReplies.push(resolve)
    })
)
const attachedGenerations = new Set<number>()
let installation: BrowserClientPageRendererInstallation | null = null

beforeEach(() => {
  wakeReplies = []
  wakeClientPage.mockClear()
  attachedGenerations.clear()
  consumeBrowserPageDeferredNavigation(PAGE_ID)
  Object.assign(window, { api: { browser: { wakeClientPage } } })
  installation = installBrowserClientPageRenderer({
    subscribe: () => () => {},
    registry: {
      attachPage: (page) => {
        if (!attachedGenerations.has(page.pageHostGeneration)) {
          throw new Error('browser_client_page_renderer_visible_page_unavailable')
        }
        return {
          webview: document.createElement('webview'),
          nextMetadataRevision: () => 1,
          detach: () => {}
        }
      },
      hasAttachedPage: (page) => attachedGenerations.has(page.pageHostGeneration),
      findAttachedWebview: () => null,
      dispose: () => {},
      getMemoryProfile: () => ({
        retainedPageCount: 0,
        attachingPageCount: 0,
        attachedPageCount: 0,
        retiringPageCount: 0,
        partitionCount: 0
      }),
      mountPage: async () => ({ webContentsId: 1 }),
      rekeyPage: () => {},
      retirePage: () => {}
    }
  })
})

afterEach(() => {
  installation?.dispose()
  installation = null
})

type PaneState = { loading: boolean; loadError: BrowserLoadError | null }

/**
 * The client-hosted pane's recovery wiring: its attachment hook, its Reload actions, and the
 * attach-failure branch of its attach effect, which re-runs on every remount revision.
 */
function renderPane(initial: PaneState) {
  const state: PaneState = { ...initial }
  const onUpdatePageState = vi.fn((_pageId: string, updates: Partial<PaneState>) => {
    Object.assign(state, updates)
  })
  const hook = renderHook(
    ({ generation }: { generation: number }) => {
      const loadFailureRef = useRef<BrowserLoadError | null>(initial.loadError)
      const attach = useClientHostedPageAttachment(PAGE_ID, onUpdatePageState, loadFailureRef)
      const browserTab: BrowserPage = {
        id: PAGE_ID,
        workspaceId: 'workspace-1',
        worktreeId: 'worktree-1',
        url: 'http://localhost:3000/',
        title: 'localhost',
        faviconUrl: null,
        canGoBack: false,
        canGoForward: false,
        createdAt: 1,
        ...state
      }
      const reload = useBrowserPageReloadActions({
        browserTab,
        webviewRef: { current: null },
        onUpdatePageStateRef: { current: onUpdatePageState },
        ...attach.reloadRecovery
      })
      const { remountRevision, setAttachmentError, wakeWhenShown } = attach
      useEffect(() => {
        if (remountRevision === 0) {
          return
        }
        const container = document.createElement('div')
        try {
          attachBrowserClientPageToViewport(
            { browserPageId: PAGE_ID, pageHostGeneration: generation },
            container
          )
        } catch (error) {
          const code = error instanceof Error ? error.message : 'browser_client_page_unavailable'
          return wakeWhenShown(container, generation, code)
        }
        setAttachmentError(null)
        return undefined
      }, [generation, remountRevision, setAttachmentError, wakeWhenShown])
      return { attach, reload, loadFailureRef }
    },
    { initialProps: { generation: 3 } }
  )
  // Main re-parked the page after its first load failed: this window never marked it freed.
  act(() => hook.result.current.attach.recoverLostGuest(document.createElement('div'), 3))
  return { hook, state }
}

async function settleWake(outcome: BrowserClientPageWakeOutcome): Promise<void> {
  await act(async () => {
    wakeReplies.shift()?.(outcome)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('client-hosted pane Reload after main re-parks a restored page', () => {
  it('shows the unavailable notice without waking on its own', () => {
    const { hook, state } = renderPane({ loading: true, loadError: STALE_FAILURE })
    expect(hook.result.current.attach.attachmentError).toBe('browser_client_page_guest_unavailable')
    expect(state.loading).toBe(false)
    expect(wakeClientPage).not.toHaveBeenCalled()
  })

  it('reopens the page on Reload and drops the failure that Reload answered', async () => {
    const { hook, state } = renderPane({ loading: false, loadError: STALE_FAILURE })

    act(() => hook.result.current.reload.runReloadTrigger('button'))
    expect(wakeClientPage).toHaveBeenCalledWith({ browserPageId: PAGE_ID, pageHostGeneration: 3 })
    expect(state).toEqual({ loading: true, loadError: STALE_FAILURE })

    attachedGenerations.add(3)
    await settleWake('woken')
    expect(state).toEqual({ loading: true, loadError: null })
    expect(hook.result.current.loadFailureRef.current).toBeNull()
    expect(hook.result.current.attach.attachmentError).toBeNull()
    expect(hook.result.current.attach.reloadRecovery.onGuestMissing).toBeUndefined()
  })

  it('lets one Reload own the wake while repeated presses join it', async () => {
    const { hook } = renderPane({ loading: false, loadError: null })

    act(() => hook.result.current.reload.runReloadTrigger('button'))
    act(() => hook.result.current.reload.runReloadTrigger('reload'))
    act(() => hook.result.current.reload.reloadWebviewOrRecoverGuest(true))
    expect(wakeClientPage).toHaveBeenCalledTimes(1)
    expect(hook.result.current.attach.remountRevision).toBe(1)

    attachedGenerations.add(3)
    await settleWake('woken')
    expect(hook.result.current.attach.remountRevision).toBe(2)
    expect(hook.result.current.attach.attachmentError).toBeNull()
  })

  it('keeps the notice and failure when main no longer holds the page, and Reload can try again', async () => {
    const { hook, state } = renderPane({ loading: false, loadError: STALE_FAILURE })

    act(() => hook.result.current.reload.runReloadTrigger('reload'))
    await settleWake('unavailable')
    expect(hook.result.current.attach.attachmentError).toBe(
      'browser_client_page_renderer_visible_page_unavailable'
    )
    expect(state).toEqual({ loading: false, loadError: STALE_FAILURE })

    act(() => hook.result.current.reload.runReloadTrigger('reload'))
    expect(wakeClientPage).toHaveBeenCalledTimes(2)
  })

  it('reports protected relocation and only forces discard on explicit reopenHere', async () => {
    const { hook, state } = renderPane({ loading: false, loadError: null })

    act(() => hook.result.current.reload.runReloadTrigger('reload'))
    expect(wakeClientPage).toHaveBeenLastCalledWith({
      browserPageId: PAGE_ID,
      pageHostGeneration: 3
    })
    await settleWake('protected')
    expect(hook.result.current.attach.attachmentError).toBe(
      BROWSER_CLIENT_PAGE_RELOCATION_PROTECTED
    )
    expect(state.loading).toBe(false)

    act(() => hook.result.current.attach.reopenHere())
    expect(wakeClientPage).toHaveBeenLastCalledWith({
      browserPageId: PAGE_ID,
      pageHostGeneration: 3,
      force: true
    })
    attachedGenerations.add(3)
    await settleWake('woken')
    expect(hook.result.current.attach.attachmentError).toBeNull()
  })

  it('makes Stop drop a typed URL waiting for a guest instead of waking one', () => {
    const { hook, state } = renderPane({ loading: false, loadError: null })
    deferBrowserPageNavigation(PAGE_ID, 'https://example.com/')
    state.loading = true
    hook.rerender({ generation: 3 })

    act(() => hook.result.current.reload.runReloadTrigger('button'))
    expect(wakeClientPage).not.toHaveBeenCalled()
    expect(state.loading).toBe(false)
    expect(consumeBrowserPageDeferredNavigation(PAGE_ID)).toBeNull()
  })

  it('keeps a Reload in flight when Stop is pressed, but drops a URL typed meanwhile', () => {
    const { hook, state } = renderPane({ loading: false, loadError: null })
    act(() => hook.result.current.reload.runReloadTrigger('button'))
    deferBrowserPageNavigation(PAGE_ID, 'https://example.com/')
    hook.rerender({ generation: 3 })

    act(() => hook.result.current.reload.runReloadTrigger('button'))
    expect(wakeClientPage).toHaveBeenCalledTimes(1)
    expect(state.loading).toBe(true)
    expect(consumeBrowserPageDeferredNavigation(PAGE_ID)).toBeNull()
  })

  it('hands no retry to a newer generation, so a late wake reply changes nothing', async () => {
    const { hook, state } = renderPane({ loading: false, loadError: STALE_FAILURE })
    act(() => hook.result.current.reload.runReloadTrigger('reload'))
    expect(wakeClientPage).toHaveBeenCalledTimes(1)

    hook.rerender({ generation: 4 })
    expect(wakeClientPage).toHaveBeenCalledTimes(2)
    expect(state.loading).toBe(false)
    attachedGenerations.add(3)
    await settleWake('woken')
    expect(state.loadError).toBe(STALE_FAILURE)
    expect(hook.result.current.attach.remountRevision).toBe(1)
  })

  it('does not wake again by itself when the reopened page is re-parked once more', async () => {
    const { hook } = renderPane({ loading: false, loadError: null })
    act(() => hook.result.current.reload.runReloadTrigger('reload'))
    attachedGenerations.add(3)
    await settleWake('woken')

    attachedGenerations.delete(3)
    act(() => hook.result.current.attach.recoverLostGuest(document.createElement('div'), 3))
    expect(hook.result.current.attach.attachmentError).toBe('browser_client_page_guest_unavailable')
    expect(wakeClientPage).toHaveBeenCalledTimes(1)
  })
})
