// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserClientPageRetainedRegistry } from './browser-client-page-retained-registry'
import {
  admitBrowserPageMount,
  releaseBrowserPageMount
} from '../retention/browser-page-mount-admission'
import { updateBrowserGuestProtection } from '../browser-guest-activity'

let nextGuestId = 40
const guests: { webview: Electron.WebviewTag; destroy(): void }[] = []

function createGuest(): Electron.WebviewTag {
  const webContentsId = ++nextGuestId
  let alive = true
  const webview = Object.assign(document.createElement('webview'), {
    getWebContentsId: () => {
      if (!alive) {
        throw new Error('guest destroyed')
      }
      return webContentsId
    }
  })
  guests.push({
    webview,
    destroy: () => {
      alive = false
      webview.dispatchEvent(new Event('destroyed'))
    }
  })
  return webview
}

const registries: BrowserClientPageRetainedRegistry[] = []
afterEach(() => {
  for (const registry of registries.splice(0)) {
    registry.dispose()
  }
  guests.length = 0
})

function page(pageHostGeneration: number) {
  return { partition: 'persist:orca-browser', browserPageId: 'page-a', pageHostGeneration }
}

async function mountAndPublish(
  registry: BrowserClientPageRetainedRegistry,
  generation: number,
  reports: number
): Promise<number[]> {
  const mounted = registry.mountPage(page(generation))
  const guest = guests.at(-1)?.webview
  guest?.dispatchEvent(new Event('did-finish-load'))
  guest?.dispatchEvent(new Event('did-stop-loading'))
  await mounted
  const container = document.createElement('div')
  document.body.append(container)
  const attachment = registry.attachPage(page(generation), container)
  const revisions = Array.from({ length: reports }, () => attachment.nextMetadataRevision())
  attachment.detach()
  return revisions
}

describe('BrowserClientPageRetainedRegistry metadata revisions', () => {
  it('continues the count when main re-parks a page this window never freed and remakes it', async () => {
    const registry = new BrowserClientPageRetainedRegistry({ document, createWebview: createGuest })
    registries.push(registry)
    expect(await mountAndPublish(registry, 3, 3)).toEqual([1, 2, 3])

    // A failed reopen: main retires the guest and later remakes the same page generation.
    registry.retirePage(page(3))
    guests.at(-1)?.destroy()

    expect(await mountAndPublish(registry, 3, 1)).toEqual([4])
  })

  it('starts a newer generation from its own count', async () => {
    const registry = new BrowserClientPageRetainedRegistry({ document, createWebview: createGuest })
    registries.push(registry)
    await mountAndPublish(registry, 3, 2)
    registry.retirePage(page(3))
    guests.at(-1)?.destroy()

    expect(await mountAndPublish(registry, 4, 1)).toEqual([1])
  })
})

function createElectronLikeGuest(options: { attachId?: number | null } = {}) {
  const webContentsId = options.attachId === undefined ? ++nextGuestId : options.attachId
  let attached = false
  let alive = true
  const webview = Object.assign(document.createElement('webview'), {
    getWebContentsId: () => {
      // Real Electron webviews throw once removed from the DOM or before attachment.
      if (!alive || !attached || !webview.isConnected || webContentsId === null) {
        throw new Error('guest unavailable')
      }
      return webContentsId
    }
  })
  return {
    webContentsId,
    webview,
    attach: () => {
      attached = true
      webview.dispatchEvent(new Event('did-attach'))
    },
    destroy: () => {
      alive = false
      webview.dispatchEvent(new Event('destroyed'))
    }
  }
}

describe('BrowserClientPageRetainedRegistry retirePage guest observations', () => {
  it('reports absent when no page exists or an attaching webview never attached a guest', async () => {
    let created: ReturnType<typeof createElectronLikeGuest> | null = null
    const registry = new BrowserClientPageRetainedRegistry({
      document,
      createWebview: () => {
        created = createElectronLikeGuest()
        return created.webview
      }
    })
    registries.push(registry)

    expect(registry.retirePage(page(1))).toEqual({ status: 'absent' })

    const mount = registry.mountPage(page(2))
    expect(created).not.toBeNull()
    expect(registry.retirePage(page(2))).toEqual({ status: 'absent' })
    await expect(mount).rejects.toThrow('browser_client_page_renderer_page_retired')
  })

  it('captures webContentsId before DOM removal for attaching, attached, and already-retiring guests', async () => {
    const created: ReturnType<typeof createElectronLikeGuest>[] = []
    const registry = new BrowserClientPageRetainedRegistry({
      document,
      attachTimeoutMs: 20,
      createWebview: () => {
        const guest = createElectronLikeGuest()
        created.push(guest)
        return guest.webview
      }
    })
    registries.push(registry)

    // Attaching guest whose did-attach fired before mount finished.
    const attachingMount = registry.mountPage(page(3))
    const attachingGuest = created.at(-1)!
    attachingGuest.attach()
    expect(registry.retirePage(page(3))).toEqual({
      status: 'retiring',
      webContentsId: attachingGuest.webContentsId
    })
    await expect(attachingMount).rejects.toThrow('browser_client_page_renderer_page_retired')
    // Retry before destroyed still reports the exact guest id; after destroyed it reports absent.
    expect(registry.retirePage(page(3))).toEqual({
      status: 'retiring',
      webContentsId: attachingGuest.webContentsId
    })
    attachingGuest.destroy()
    expect(registry.retirePage(page(3))).toEqual({ status: 'absent' })

    // Attach timeout transitions the page to retiring before retirePage arrives.
    const timedOutMount = registry.mountPage(page(4))
    const timedOutGuest = created.at(-1)!
    timedOutGuest.attach()
    await expect(timedOutMount).rejects.toThrow('browser_client_page_renderer_attach_timeout')
    expect(registry.retirePage(page(4))).toEqual({
      status: 'retiring',
      webContentsId: timedOutGuest.webContentsId
    })
    timedOutGuest.destroy()
    expect(registry.retirePage(page(4))).toEqual({ status: 'absent' })
  })

  it('reports unknown when attachment was observed without a readable guest id until destroyed', async () => {
    let guest!: ReturnType<typeof createElectronLikeGuest>
    const registry = new BrowserClientPageRetainedRegistry({
      document,
      createWebview: () => {
        guest = createElectronLikeGuest({ attachId: null })
        return guest.webview
      }
    })
    registries.push(registry)

    const mount = registry.mountPage(page(5))
    guest.attach()
    expect(registry.retirePage(page(5))).toEqual({ status: 'unknown' })
    await expect(mount).rejects.toThrow('browser_client_page_renderer_page_retired')

    guest.destroy()
    expect(registry.retirePage(page(5))).toEqual({ status: 'absent' })
  })
})

describe('BrowserClientPageRetainedRegistry hidden layout and LRU eviction', () => {
  it('hides inactive non-blank hosts with display:none without 1x1 shrink, and keeps mount-admitted hosts paintable', async () => {
    const registry = new BrowserClientPageRetainedRegistry({ document, createWebview: createGuest })
    registries.push(registry)
    const id = {
      partition: 'persist:orca-browser',
      browserPageId: 'page-layout',
      pageHostGeneration: 1
    }
    const mounted = registry.mountPage(id)
    const guest = guests.at(-1)!.webview
    guest.dispatchEvent(new Event('did-finish-load'))
    guest.dispatchEvent(new Event('did-stop-loading'))
    await mounted

    const host = guest.parentElement
    expect(host).toBeInstanceOf(HTMLDivElement)
    if (!(host instanceof HTMLDivElement)) {
      throw new Error('expected retained host div')
    }
    const container = document.createElement('div')
    document.body.append(container)
    let box = new DOMRect(20, 30, 900, 600)
    container.getBoundingClientRect = () => box
    container.checkVisibility = () => box.width > 0 && box.height > 0

    const attachment = registry.attachPage(id, container)
    guest.dispatchEvent(
      Object.assign(new Event('load-commit'), { isMainFrame: true, url: 'https://example.com' })
    )
    expect(host.style.display).toBe('flex')
    expect(host.style.width).toBe('900px')
    expect(host.style.height).toBe('600px')

    // Detaching hides the page with display:none while keeping its previous viewport dimensions.
    attachment.detach()
    expect(host.style.display).toBe('none')
    expect(host.style.width).toBe('900px')
    expect(host.style.height).toBe('600px')

    // Mount admission restores display:flex at opacity 0 so Chromium can paint in the background.
    admitBrowserPageMount(id.browserPageId)
    try {
      guest.dispatchEvent(
        Object.assign(new Event('load-commit'), { isMainFrame: true, url: 'https://example.com' })
      )
      expect(host.style.display).toBe('flex')
      expect(host.style.opacity).toBe('0')
    } finally {
      releaseBrowserPageMount(id.browserPageId)
      container.remove()
    }
  })

  it('evicts the least-recently-used clean hidden page at capacity while protecting visible and dirty pages', async () => {
    const evictedIds: string[] = []
    const registry = new BrowserClientPageRetainedRegistry({
      document,
      createWebview: createGuest,
      maxPages: 3,
      maxPagesPerPartition: 3,
      evictPage: vi.fn(async ({ browserPageId }) => {
        evictedIds.push(browserPageId)
        return true
      })
    })
    registries.push(registry)

    const mountReady = async (browserPageId: string) => {
      const mounted = registry.mountPage({
        partition: 'persist:orca-browser',
        browserPageId,
        pageHostGeneration: 1
      })
      const guest = guests.at(-1)!
      guest.webview.dispatchEvent(new Event('did-finish-load'))
      guest.webview.dispatchEvent(new Event('did-stop-loading'))
      const result = await mounted
      return { ...result, guest }
    }

    const first = await mountReady('page-1-protected')
    const second = await mountReady('page-2-visible')
    const third = await mountReady('page-3-lru-clean')

    updateBrowserGuestProtection({
      browserPageId: 'page-1-protected',
      webContentsId: first.webContentsId,
      protection: 'protected',
      reason: 'edits'
    })

    const visibleContainer = document.createElement('div')
    document.body.append(visibleContainer)
    visibleContainer.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)
    visibleContainer.checkVisibility = () => true
    const visibleAttachment = registry.attachPage(
      { browserPageId: 'page-2-visible', pageHostGeneration: 1 },
      visibleContainer
    )

    try {
      const fourthPromise = registry.mountPage({
        partition: 'persist:orca-browser',
        browserPageId: 'page-4-new',
        pageHostGeneration: 1
      })
      await Promise.resolve()
      await Promise.resolve()
      const fourthGuest = guests.at(-1)!
      fourthGuest.webview.dispatchEvent(new Event('did-finish-load'))
      fourthGuest.webview.dispatchEvent(new Event('did-stop-loading'))
      await fourthPromise

      expect(evictedIds).toEqual(['page-3-lru-clean'])
      expect(
        registry.hasAttachedPage({ browserPageId: 'page-1-protected', pageHostGeneration: 1 })
      ).toBe(true)
      expect(
        registry.hasAttachedPage({ browserPageId: 'page-2-visible', pageHostGeneration: 1 })
      ).toBe(true)
      expect(
        registry.hasAttachedPage({ browserPageId: 'page-3-lru-clean', pageHostGeneration: 1 })
      ).toBe(false)
      expect(registry.hasAttachedPage({ browserPageId: 'page-4-new', pageHostGeneration: 1 })).toBe(
        true
      )
      expect(third.guest.webview.isConnected).toBe(false)
      expect(second.guest.webview.isConnected).toBe(true)
    } finally {
      visibleAttachment.detach()
      visibleContainer.remove()
    }
  })
})
