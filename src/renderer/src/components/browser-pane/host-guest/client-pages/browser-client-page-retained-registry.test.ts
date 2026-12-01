// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { BrowserClientPageRetainedRegistry } from './browser-client-page-retained-registry'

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
