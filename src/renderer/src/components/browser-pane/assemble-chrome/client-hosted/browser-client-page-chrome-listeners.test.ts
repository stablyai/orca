// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { acceptBrowserGuestMetadata } from '../../host-guest/metadata/browser-guest-metadata-cache'
import { createBrowserClientPageRetainedElements } from '../../host-guest/client-pages/browser-client-page-retained-elements'
import { reportedBrowserGuestFavicons } from '../../host-guest/metadata/browser-guest-reported-favicons'
import { bindBrowserClientPageChromeListeners } from './browser-client-page-chrome-listeners'

const PNG_16 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGNQcEj4TwlmGDVg1IBRA4aLAQDSpr8QjSLELAAAAABJRU5ErkJggg=='
const PNG_32 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAMElEQVR4nO3OIQEAAAgDMKIQhSj0LwExbibmVz17SSUgICAgICAgICAgICAgIJAOPKKj/FvygFBLAAAAAElFTkSuQmCC'
const PAGE_URL = 'http://127.0.0.1:3773/app'
let nextGuestId = 1

function loopbackGuest({ committed = true } = {}) {
  const webContentsId = nextGuestId++
  const answers: ((answer: unknown) => void)[] = []
  const webview = Object.assign(document.createElement('webview'), {
    getWebContentsId: () => webContentsId,
    executeJavaScript: () => new Promise<unknown>((resolve) => answers.push(resolve))
  })
  createBrowserClientPageRetainedElements({
    createWebview: () => webview,
    document,
    identity: { browserPageId: 'page-1', partition: 'test' },
    restoresHistory: false
  })
  const commit = (url: string): void => {
    webview.dispatchEvent(Object.assign(new Event('did-navigate'), { url }))
  }
  let revision = 0
  const setUrl = (url: string): void => {
    revision += 1
    acceptBrowserGuestMetadata({
      browserPageId: 'page-1',
      webContentsId,
      revision,
      navigationRevision: revision,
      kind: 'navigation',
      url,
      title: '',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      errorPage: false,
      loadError: null,
      hasCertificateFailure: false
    })
  }
  if (committed) {
    setUrl(PAGE_URL)
    commit(PAGE_URL)
  }
  const bind = () => {
    const shown: unknown[] = []
    const published: unknown[] = []
    const unbind = bindBrowserClientPageChromeListeners(webview, {
      browserPageId: 'page-1',
      updatePageState: (_pageId, updates) => shown.push(updates.faviconUrl),
      publishFavicon: (faviconUrl) => published.push(faviconUrl),
      dismissAddressBarSuggestions: () => {},
      applyViewportPreset: () => {}
    })
    return { shown, published, unbind }
  }
  const emitIcon = (favicons = ['http://127.0.0.1:3773/favicon.ico']): void => {
    webview.dispatchEvent(Object.assign(new Event('page-favicon-updated'), { favicons }))
  }
  const startNavigation = (url: string): void => {
    webview.dispatchEvent(
      Object.assign(new Event('did-start-navigation'), { isMainFrame: true, isInPlace: false, url })
    )
  }
  const commitNavigation = (url: string): void => {
    setUrl(url)
    commit(url)
  }
  const navigate = (url: string): void => {
    startNavigation(url)
    commitNavigation(url)
  }
  // Electron repeats no icon event here: the reloaded page has the same icon list.
  const commitReload = (): void => {
    webview.dispatchEvent(
      Object.assign(new Event('did-start-navigation'), {
        isMainFrame: true,
        isInPlace: false,
        url: PAGE_URL
      })
    )
    commit(PAGE_URL)
  }
  const finishLoad = (): void => {
    webview.dispatchEvent(new Event('did-finish-load'))
  }
  return {
    webview,
    answers,
    bind,
    emitIcon,
    navigate,
    commitReload,
    finishLoad,
    startNavigation,
    commitNavigation
  }
}

it('never clears the icon while a guest read is pending or cached', async () => {
  const guest = loopbackGuest()
  const pane = guest.bind()
  guest.emitIcon()
  expect(pane.shown).toEqual([])
  guest.answers[0]?.(PNG_16)
  await vi.waitFor(() => expect(pane.shown).toEqual([PNG_16]))
  guest.emitIcon()
  await vi.waitFor(() => expect(pane.shown).toEqual([PNG_16, PNG_16]))
  expect(pane.published).toEqual([PNG_16, PNG_16])
  expect(guest.answers).toHaveLength(1)
  pane.unbind()
})

it('ignores an icon that arrives after the page left its origin', async () => {
  const guest = loopbackGuest()
  const pane = guest.bind()
  guest.emitIcon()
  guest.navigate('https://example.com/')
  guest.answers[0]?.(PNG_16)
  await new Promise((resolve) => setImmediate(resolve))
  expect(pane.shown).toEqual([null])
  expect(pane.published).toEqual([null])
  pane.unbind()
})

it('shows an icon whose pane closed during the read once a pane returns', async () => {
  const guest = loopbackGuest()
  const closed = guest.bind()
  guest.emitIcon()
  closed.unbind()
  const reopened = guest.bind()
  guest.answers[0]?.(PNG_16)
  await vi.waitFor(() => expect(reopened.shown).toEqual([PNG_16]))
  expect(closed.shown).toEqual([])
  expect(guest.answers).toHaveLength(1)
  reopened.unbind()
})

it('reads the icon again once per reloaded document, keeping the shown one until then', async () => {
  const guest = loopbackGuest()
  const pane = guest.bind()
  guest.emitIcon()
  guest.finishLoad()
  expect(guest.answers).toHaveLength(1)
  guest.answers[0]?.(null)
  await vi.waitFor(() => expect(pane.shown).toEqual([null]))

  guest.commitReload()
  expect(guest.answers).toHaveLength(1)
  guest.finishLoad()
  expect(guest.answers).toHaveLength(2)
  guest.answers[1]?.(PNG_16)
  await vi.waitFor(() => expect(pane.shown).toEqual([null, PNG_16]))

  guest.finishLoad()
  await vi.waitFor(() => expect(pane.shown).toEqual([null, PNG_16, PNG_16]))
  expect(guest.answers).toHaveLength(2)

  guest.commitReload()
  guest.finishLoad()
  await new Promise((resolve) => setImmediate(resolve))
  expect(guest.answers).toHaveLength(3)
  expect(pane.shown).toEqual([null, PNG_16, PNG_16])
  guest.answers[2]?.(PNG_32)
  await vi.waitFor(() => expect(pane.shown).toEqual([null, PNG_16, PNG_16, PNG_32]))
  expect(pane.published).toEqual([null, PNG_16, PNG_16, PNG_32])
  pane.unbind()
})

it('does not wait for a read whose document a reload replaced', async () => {
  const guest = loopbackGuest()
  const pane = guest.bind()
  guest.emitIcon()
  guest.commitReload()
  guest.finishLoad()
  expect(guest.answers).toHaveLength(2)
  guest.answers[0]?.(null)
  await new Promise((resolve) => setImmediate(resolve))
  expect(pane.shown).toEqual([])
  guest.answers[1]?.(PNG_16)
  await vi.waitFor(() => expect(pane.shown).toEqual([PNG_16]))
  pane.unbind()
})

it('shows the icon of a page that loaded before any pane showed it', async () => {
  const guest = loopbackGuest()
  guest.emitIcon()
  guest.finishLoad()
  const pane = guest.bind()
  guest.answers[0]?.(PNG_16)
  await vi.waitFor(() => expect(pane.shown).toEqual([PNG_16]))
  expect(pane.published).toEqual([PNG_16])
  pane.unbind()
})

it('shows the icon again when the page returns to its site without a new icon event', async () => {
  const guest = loopbackGuest()
  const pane = guest.bind()
  guest.emitIcon()
  guest.answers[0]?.(PNG_16)
  await vi.waitFor(() => expect(pane.shown).toEqual([PNG_16]))
  guest.navigate('about:blank')
  guest.finishLoad()
  expect(pane.shown).toEqual([PNG_16, null])
  guest.navigate(PAGE_URL)
  guest.finishLoad()
  expect(guest.answers).toHaveLength(2)
  guest.answers[1]?.(PNG_32)
  await vi.waitFor(() => expect(pane.shown).toEqual([PNG_16, null, PNG_32]))
  pane.unbind()
})

it.each([
  ['another icon', ['https://cdn.example.com/new.png'], 'https://cdn.example.com/new.png'],
  ['no icon', ['data:,'], null]
])('shows %s that the page chose while its pane was closed', (_name, favicons, expected) => {
  const guest = loopbackGuest()
  const closed = guest.bind()
  guest.emitIcon()
  closed.unbind()
  guest.emitIcon(favicons)
  const reopened = guest.bind()
  expect(reopened.shown).toEqual([expected])
  reopened.unbind()
})

it('never shows a missed icon on another site', () => {
  const guest = loopbackGuest()
  guest.emitIcon(['https://cdn.example.com/icon.png'])
  guest.navigate('https://example.com/')
  const pane = guest.bind()
  guest.finishLoad()
  expect(pane.shown).toEqual([])
  pane.unbind()
})

it('forgets an icon that came before the site was known', () => {
  const guest = loopbackGuest({ committed: false })
  guest.emitIcon(['https://cdn.example.com/icon.png'])
  guest.navigate('https://example.com/')
  const pane = guest.bind()
  guest.finishLoad()
  expect(pane.shown).toEqual([])
  pane.unbind()
})

it('does not keep inline icons that are too long to read', () => {
  const guest = loopbackGuest()
  guest.emitIcon([`data:image/png;base64,${'A'.repeat(64 * 1024)}`, PNG_16])
  expect(reportedBrowserGuestFavicons(guest.webview)?.favicons).toEqual([PNG_16])
})

it('clears a missed icon when a navigation that began before the pane opened reaches another site', () => {
  const guest = loopbackGuest()
  guest.emitIcon(['https://cdn.example.com/icon.png'])
  guest.startNavigation('https://example.com/')
  const pane = guest.bind()
  expect(pane.shown).toEqual(['https://cdn.example.com/icon.png'])
  guest.commitNavigation('https://example.com/')
  guest.finishLoad()
  expect(pane.shown).toEqual(['https://cdn.example.com/icon.png', null])
  expect(pane.published).toEqual(['https://cdn.example.com/icon.png', null])
  pane.unbind()
})
