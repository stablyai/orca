// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PinnedWebsite } from '#shared/browser/pinned-websites'
import { PINNED_WEBSITES_OWNER_ID } from '#shared/browser/pinned-websites'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { attachBrowserPageWebview } from '@/components/browser-pane/host-guest/lifecycle/attach-browser-page-webview'
import {
  acceptBrowserGuestMetadata,
  clearBrowserGuestMetadata
} from '@/lib/browser/guest/browser-guest-metadata-cache'
import { failedBrowserPageAttachments } from '@/lib/browser/guest/browser-page-deferred-attach'
import {
  ensureBrowserPageViewport,
  registerBrowserOverlaySlotViewport,
  removeBrowserPageViewport
} from '@/lib/browser/guest/browser-page-viewport'
import {
  registerPersistentWebview,
  unregisterPersistentWebview,
  webviewRegistry
} from '@/lib/browser/guest/webview-registry'
import {
  clearLiveBrowserUrl,
  rememberLiveBrowserUrl
} from '@/lib/browser/navigation/live-browser-url-registry'
import { useAppStore } from '@/store/index'
import {
  ensureWebsiteBrowser,
  finalizePendingWebsiteUnpin,
  setPendingWebsiteUnpinRestoring,
  stagePendingWebsiteUnpin,
  usePendingWebsiteUnpinsStore,
  websiteBrowserId,
  websiteBrowserPage
} from '@/store/pinned-website-browsers'
import { readPinnedWebsites, updatePinnedWebsite } from './pinned-websites'

const INITIAL_STORE_STATE = {
  settings: useAppStore.getState().settings,
  browserTabsByWorktree: useAppStore.getState().browserTabsByWorktree,
  browserPagesByWorkspace: useAppStore.getState().browserPagesByWorkspace,
  activeView: useAppStore.getState().activeView,
  worktreeNavHistory: useAppStore.getState().worktreeNavHistory,
  worktreeNavHistoryIndex: useAppStore.getState().worktreeNavHistoryIndex
}

const cleanupFns: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanupFns.splice(0).toReversed()) {
    cleanup()
  }
  clearBrowserGuestMetadata()
  useAppStore.setState(INITIAL_STORE_STATE)
  vi.restoreAllMocks()
})

function makeWebsite(id: string, url: string): PinnedWebsite {
  return {
    id,
    url,
    name: 'Form',
    icon: 'site',
    iconUrl: null,
    customIconUrl: null,
    color: '#8b5cf6',
    profileId: null,
    links: 'orca'
  }
}

function setupParkedWebsite({
  id,
  pinnedUrl,
  liveUrl = pinnedUrl,
  webContentsId = 41
}: {
  id: string
  pinnedUrl: string
  liveUrl?: string
  webContentsId?: number
}) {
  const site = makeWebsite(id, pinnedUrl)
  const defaults = getDefaultSettings('/home')
  const updateSettings = vi.fn(async (updates: Partial<typeof defaults>) => ({
    ...defaults,
    ...useAppStore.getState().settings,
    ...updates
  }))
  const previousWindowApi: unknown = Reflect.get(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      settings: { set: updateSettings },
      ui: {
        onSystemResumed: vi.fn(() => () => {})
      },
      browser: {
        unregisterGuest: vi.fn().mockResolvedValue(undefined),
        registerGuest: vi.fn().mockResolvedValue(true),
        isGuestRegistered: vi.fn().mockResolvedValue(true),
        repairGuestRegistration: vi.fn().mockResolvedValue(true),
        notifyActiveTabChanged: vi.fn().mockResolvedValue(undefined),
        getGuestMetadata: vi.fn().mockResolvedValue(null),
        preparePageAttach: vi.fn().mockResolvedValue('data:text/html,orca-browser-attach-test'),
        onPageAttachFailed: vi.fn(() => () => {})
      }
    }
  })
  cleanupFns.push(() => {
    Object.defineProperty(window, 'api', { configurable: true, value: previousWindowApi })
  })

  useAppStore.setState({
    settings: { ...defaults, pinnedWebsites: [site] },
    activeView: 'terminal',
    worktreeNavHistory: [],
    worktreeNavHistoryIndex: -1
  })
  ensureWebsiteBrowser(site)
  const page = websiteBrowserPage(site.id)
  if (!page) {
    throw new Error('Expected website browser page to exist')
  }
  if (liveUrl !== pinnedUrl) {
    useAppStore.getState().setBrowserPageUrl(page.id, liveUrl)
  }

  const slot = document.createElement('div')
  document.body.appendChild(slot)
  const workspaceId = websiteBrowserId(site.id)
  registerBrowserOverlaySlotViewport(workspaceId, slot)
  const viewport = ensureBrowserPageViewport(page.id, workspaceId)
  if (!viewport) {
    throw new Error('Expected browser page viewport')
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom creates a generic HTMLElement for custom tag 'webview'; we attach the required Electron webview methods below.
  const webview = document.createElement('webview') as Electron.WebviewTag
  webview.setAttribute('partition', 'persist:default')
  webview.setAttribute('src', pinnedUrl)
  Object.defineProperty(webview, 'getWebContentsId', {
    configurable: true,
    value: () => webContentsId
  })
  Object.defineProperty(webview, 'isLoading', {
    configurable: true,
    value: () => false
  })
  viewport.content.appendChild(webview)
  registerPersistentWebview(page.id, webview)
  rememberLiveBrowserUrl(page.id, liveUrl)
  acceptBrowserGuestMetadata({
    kind: 'stop',
    browserPageId: page.id,
    webContentsId,
    revision: 1,
    navigationRevision: 1,
    url: liveUrl,
    title: 'Form',
    loading: false,
    canGoBack: true,
    canGoForward: false,
    errorPage: false,
    loadError: null,
    hasCertificateFailure: false
  })

  cleanupFns.push(() => {
    unregisterPersistentWebview(page.id)
    clearLiveBrowserUrl(page.id)
    removeBrowserPageViewport(page.id)
    registerBrowserOverlaySlotViewport(workspaceId, null)
    slot.remove()
  })

  return { site, page, workspaceId, webview }
}

function reattachParkedWebview({
  pageId,
  workspaceId,
  storeUrl
}: {
  pageId: string
  workspaceId: string
  storeUrl: string
}) {
  const lastKnownWebviewUrlRef: { current: string | null } = { current: null }
  const webviewRef: { current: Electron.WebviewTag | null } = { current: null }
  const onSetUrl = vi.fn((id: string, url: string) => {
    useAppStore.getState().setBrowserPageUrl(id, url)
  })
  const detach = attachBrowserPageWebview({
    browserTabId: pageId,
    browserTabUrl: storeUrl,
    workspaceId,
    worktreeId: PINNED_WEBSITES_OWNER_ID,
    sessionProfileId: null,
    webviewPartition: 'persist:default',
    isActive: true,
    isPaintable: true,
    inputLockedRef: { current: false },
    webviewRef,
    handleInternalFileDragOverRef: { current: () => {} },
    handleInternalFileDropRef: { current: () => {} },
    dismissAddressBarSuggestionsRef: { current: null },
    isPaintableRef: { current: true },
    guestRecoveryPendingRef: { current: false },
    browserTabUrlRef: { current: storeUrl },
    addressBarValueRef: { current: storeUrl },
    activeLoadFailureRef: { current: null },
    recoveryNavigationValidationRef: { current: null },
    keepAddressBarFocusRef: { current: false },
    viewportPresetIdRef: { current: null },
    onUpdatePageStateRef: { current: () => {} },
    setGuestRecoveryGeneration: () => {},
    focusAddressBarNow: () => false,
    syncBrowserAnnotationViewportBridge: () => {},
    faviconUrlRef: { current: null },
    addressBarInputRef: { current: null },
    lastKnownWebviewUrlRef,
    invalidateBrowserAnnotationDocumentRef: { current: () => {} },
    onSetUrlRef: { current: onSetUrl },
    setBrowserOverlayViewport: () => {},
    setAddressBarValue: () => {},
    addBrowserHistoryEntryRef: { current: () => {} },
    annotationViewportBridgeTokenRef: { current: '' },
    initialBrowserUrlRef: { current: storeUrl },
    validateVisibleGuestRegistrationRef: { current: () => {} },
    retryGuestRecoveryRef: { current: () => {} },
    setFindOpen: () => {}
  })
  if (detach) {
    cleanupFns.push(detach)
  }
  return { lastKnownWebviewUrlRef, webviewRef, onSetUrl }
}

describe('updatePinnedWebsite for background pinned websites', () => {
  it('keeps the parked page alive on a fragment-only edit and preserves the new URL on reattach', async () => {
    const { site, page, workspaceId, webview } = setupParkedWebsite({
      id: 'form-site',
      pinnedUrl: 'https://example.com/form#one'
    })

    await updatePinnedWebsite(site.id, { url: 'https://example.com/form#two' })

    expect(websiteBrowserPage(site.id)?.id).toBe(page.id)
    expect(websiteBrowserPage(site.id)?.url).toBe('https://example.com/form#two')
    expect(webviewRegistry.get(page.id)).toBe(webview)

    const { lastKnownWebviewUrlRef, onSetUrl } = reattachParkedWebview({
      pageId: page.id,
      workspaceId,
      storeUrl: 'https://example.com/form#two'
    })

    expect(lastKnownWebviewUrlRef.current).toBe('https://example.com/form#one')
    expect(onSetUrl).not.toHaveBeenCalled()
    expect(websiteBrowserPage(site.id)?.url).toBe('https://example.com/form#two')
  })

  it('closes the parked background page when the document changes or initial attach is unsettled', async () => {
    const pathEdit = setupParkedWebsite({
      id: 'path-edit',
      pinnedUrl: 'https://example.com/form#one',
      webContentsId: 45
    })
    await updatePinnedWebsite(pathEdit.site.id, { url: 'https://example.com/other#one' })
    expect(websiteBrowserPage(pathEdit.site.id)).toBeUndefined()
    expect(webviewRegistry.has(pathEdit.page.id)).toBe(false)

    const navigatedAway = setupParkedWebsite({
      id: 'navigated-away',
      pinnedUrl: 'https://example.com/form#one',
      liveUrl: 'https://example.com/other',
      webContentsId: 47
    })
    await updatePinnedWebsite(navigatedAway.site.id, { url: 'https://example.com/form#two' })
    expect(websiteBrowserPage(navigatedAway.site.id)).toBeUndefined()
    expect(webviewRegistry.has(navigatedAway.page.id)).toBe(false)

    const failedAttach = setupParkedWebsite({
      id: 'failed-attach',
      pinnedUrl: 'https://example.com/form#one',
      webContentsId: 48
    })
    failedBrowserPageAttachments.set(failedAttach.page.id, { partition: 'persist:default' })
    cleanupFns.push(() => {
      failedBrowserPageAttachments.delete(failedAttach.page.id)
    })
    await updatePinnedWebsite(failedAttach.site.id, { url: 'https://example.com/form#two' })
    expect(websiteBrowserPage(failedAttach.site.id)).toBeUndefined()
    expect(webviewRegistry.has(failedAttach.page.id)).toBe(false)
  })

  it('still lets a parked guest URL win on reattach when no background edit occurred', () => {
    const { site, page, workspaceId } = setupParkedWebsite({
      id: 'bg-spa',
      pinnedUrl: 'https://example.com/app#one',
      liveUrl: 'https://example.com/app#two',
      webContentsId: 49
    })
    // Simulate guest having moved to #two while store still held #one.
    useAppStore.getState().setBrowserPageUrl(page.id, 'https://example.com/app#one')

    const { lastKnownWebviewUrlRef, onSetUrl } = reattachParkedWebview({
      pageId: page.id,
      workspaceId,
      storeUrl: 'https://example.com/app#one'
    })

    expect(onSetUrl).toHaveBeenCalledWith(page.id, 'https://example.com/app#two')
    expect(lastKnownWebviewUrlRef.current).toBe('https://example.com/app#two')
    expect(websiteBrowserPage(site.id)?.url).toBe('https://example.com/app#two')
  })
})

describe('pinned website save, icon, and unpin-hold invariants', () => {
  const defaults = getDefaultSettings('/test')
  const siteA: PinnedWebsite = {
    id: 'site-a',
    url: 'https://a.example/home',
    name: 'Site A',
    icon: 'site',
    iconUrl: 'https://a.example/icon.png',
    customIconUrl: 'data:image/png;base64,AA',
    color: '#8b5cf6',
    profileId: null,
    links: 'orca'
  }
  const {
    settings: origSettings,
    browserTabsByWorktree: origTabs,
    browserPagesByWorkspace: origPages,
    browserAudioMutedTabIds: origMuted,
    browserAudiblePageIds: origAudible,
    updateSettingsOrThrow: origUpdate,
    setBrowserTabAudioMuted: origSetMuted
  } = useAppStore.getState()

  beforeEach(() => {
    usePendingWebsiteUnpinsStore.setState({ byWebsiteId: {} })
    useAppStore.setState({
      settings: { ...defaults, pinnedWebsites: [siteA] },
      browserTabsByWorktree: {},
      browserPagesByWorkspace: {},
      browserAudioMutedTabIds: {},
      browserAudiblePageIds: {},
      updateSettingsOrThrow: async (updates) =>
        useAppStore.setState((s) => ({ settings: { ...(s.settings ?? defaults), ...updates } })),
      setBrowserTabAudioMuted: (tabId, muted) =>
        useAppStore.setState((s) => {
          const { [tabId]: _removed, ...rest } = s.browserAudioMutedTabIds
          void _removed
          return { browserAudioMutedTabIds: muted ? { ...rest, [tabId]: true } : rest }
        })
    })
  })

  afterEach(() => {
    usePendingWebsiteUnpinsStore.setState({ byWebsiteId: {} })
    useAppStore.setState({
      settings: origSettings,
      browserTabsByWorktree: origTabs,
      browserPagesByWorkspace: origPages,
      browserAudioMutedTabIds: origMuted,
      browserAudiblePageIds: origAudible,
      updateSettingsOrThrow: origUpdate,
      setBrowserTabAudioMuted: origSetMuted
    })
  })

  it('refuses dropped edits without deleting the pin, and refreshes cross-host icons only', async () => {
    await expect(updatePinnedWebsite('site-a', { url: 'javascript:alert(1)' })).rejects.toThrow()
    expect(readPinnedWebsites()).toEqual([siteA])

    await updatePinnedWebsite('site-a', { url: 'https://a.example/other' })
    expect(readPinnedWebsites()[0]?.iconUrl).toBe('https://a.example/icon.png')

    await updatePinnedWebsite('site-a', { icon: 'custom' })
    await updatePinnedWebsite('site-a', { url: 'https://b.example/page' })
    expect(readPinnedWebsites()[0]).toMatchObject({
      url: 'https://b.example/page',
      icon: 'custom',
      customIconUrl: siteA.customIconUrl,
      iconUrl: null
    })

    await updatePinnedWebsite('site-a', { icon: 'letter', iconUrl: 'https://b.example/icon.png' })
    await updatePinnedWebsite('site-a', { url: 'https://c.example/page' })
    expect(readPinnedWebsites()[0]).toMatchObject({ icon: 'letter', iconUrl: null })
  })

  it('guards pending-unpin browsers against stale tokens, active Undo, and external restore', () => {
    ensureWebsiteBrowser(siteA)
    const browserId = websiteBrowserId(siteA.id)
    const pageId = websiteBrowserPage(siteA.id)?.id ?? ''
    expect(pageId).not.toBe('')
    useAppStore.setState({
      settings: { ...defaults, pinnedWebsites: [] },
      browserAudioMutedTabIds: { [browserId]: true },
      browserAudiblePageIds: { [pageId]: true }
    })

    const hold1 = stagePendingWebsiteUnpin(siteA, true)
    const hold2 = stagePendingWebsiteUnpin(siteA, false)
    finalizePendingWebsiteUnpin(siteA.id, hold1.token)
    expect(websiteBrowserPage(siteA.id)?.id).toBe(pageId)

    expect(setPendingWebsiteUnpinRestoring(siteA.id, hold2.token, true)).toBe(true)
    finalizePendingWebsiteUnpin(siteA.id, hold2.token)
    expect(websiteBrowserPage(siteA.id)?.id).toBe(pageId)
    expect(setPendingWebsiteUnpinRestoring(siteA.id, hold2.token, false)).toBe(true)

    useAppStore.setState({ settings: { ...defaults, pinnedWebsites: [siteA] } })
    finalizePendingWebsiteUnpin(siteA.id, hold2.token)
    expect(websiteBrowserPage(siteA.id)?.id).toBe(pageId)
    expect(useAppStore.getState().browserAudioMutedTabIds[browserId]).toBeUndefined()

    const hold3 = stagePendingWebsiteUnpin(siteA, true)
    useAppStore.setState({
      settings: { ...defaults, pinnedWebsites: [] },
      browserAudioMutedTabIds: { [browserId]: true }
    })
    finalizePendingWebsiteUnpin(siteA.id, hold3.token)
    expect(websiteBrowserPage(siteA.id)).toBeUndefined()
    expect(useAppStore.getState().browserTabsByWorktree[PINNED_WEBSITES_OWNER_ID]).toEqual([])
    expect(useAppStore.getState().browserAudioMutedTabIds[browserId]).toBeUndefined()
    expect(useAppStore.getState().browserAudiblePageIds[pageId]).toBeUndefined()
  })
})
