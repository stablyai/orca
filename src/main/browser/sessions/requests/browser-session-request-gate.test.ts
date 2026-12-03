import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Session } from 'electron'
import { afterEach, describe, expect, it } from 'vitest'
import {
  isCanonicalLocalFileLinkFromLocalPage,
  isLocalFileLinkFromLocalPage
} from '../../guest-lifecycle/manager/popups/browser-local-file-link-policy'
import {
  attachGuestFileProtocolRequestGate,
  installBrowserSessionRequestGate,
  removeBrowserSessionRequestGate
} from './browser-session-request-gate'
import { isBrowserSessionWebRequestHeld } from './browser-session-web-request-owner'

type BeforeRequest = (
  details: Partial<Electron.OnBeforeRequestListenerDetails>,
  callback: (response: Electron.CallbackResponse) => void
) => void

function fakeSession(): { session: Session; listener: () => BeforeRequest | null } {
  let listener: BeforeRequest | null = null
  const fake = {
    webRequest: { onBeforeRequest: (next: BeforeRequest | null) => (listener = next) }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate only touches webRequest.onBeforeRequest and optional extensions.
  const session = fake as unknown as Session
  return { session, listener: () => listener }
}

class FakeGuest extends EventEmitter {
  url = 'http://localhost:3000/'
  loading = false
  constructor(readonly session: Session) {
    super()
  }
  isDestroyed = (): boolean => false
  getURL = (): string => this.url
  isLoading = (): boolean => this.loading
  asWebContents(): Electron.WebContents {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate uses only events, session, isDestroyed, getURL and isLoading.
    return this as unknown as Electron.WebContents
  }
  startNavigation(url: string): void {
    this.loading = true
    this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false })
  }
  commit(url: string): void {
    this.url = url
    this.emit('did-navigate', {}, url)
  }
  stopLoading(): void {
    this.loading = false
    this.emit('did-stop-loading')
  }
}

const sessions: Session[] = []
let tempRoot: string | null = null

afterEach(async () => {
  sessions.splice(0).forEach(removeBrowserSessionRequestGate)
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true })
    tempRoot = null
  }
})

function setup(): { guest: FakeGuest; held: () => boolean; listener: () => BeforeRequest | null } {
  const { session, listener } = fakeSession()
  sessions.push(session)
  installBrowserSessionRequestGate(session)
  const guest = new FakeGuest(session)
  attachGuestFileProtocolRequestGate(guest.asWebContents())
  return { guest, held: () => isBrowserSessionWebRequestHeld(session, 'onBeforeRequest'), listener }
}

describe('attachGuestFileProtocolRequestGate', () => {
  it('releases the hold when a file load stops without committing', () => {
    const { guest, held } = setup()
    expect(held()).toBe(false)
    guest.startNavigation('file:///tmp/report/index.html')
    expect(held()).toBe(true)
    guest.stopLoading()
    expect(held()).toBe(false)
  })

  it('keeps the hold while a file load is in flight and another navigation commits', () => {
    const { guest, held } = setup()
    guest.startNavigation('http://localhost:3000/next')
    guest.startNavigation('file:///tmp/report/index.html')
    guest.commit('http://localhost:3000/next')
    expect(held()).toBe(true)
    guest.commit('file:///tmp/report/index.html')
    guest.stopLoading()
    expect(held()).toBe(true)
    // Leaving the file page with no file load pending releases at once.
    guest.startNavigation('https://example.com/')
    guest.commit('https://example.com/')
    expect(held()).toBe(false)
  })

  it('releases a superseded file load only once loading settles', () => {
    const { guest, held } = setup()
    guest.startNavigation('file:///tmp/report/index.html')
    guest.startNavigation('https://example.com/')
    guest.commit('https://example.com/')
    expect(held()).toBe(true)
    guest.stopLoading()
    expect(held()).toBe(false)
  })

  it('checks file subresources against the committed page, not a pushState-rewritten URL', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-file-gate-'))
    const previewDir = join(tempRoot, 'preview')
    await mkdir(previewDir)
    const secretPath = join(tempRoot, 'secret.txt')
    await writeFile(secretPath, 'SECRET')
    const { guest, listener } = setup()
    guest.startNavigation(pathToFileURL(join(previewDir, 'index.html')).href)
    guest.commit(pathToFileURL(join(previewDir, 'index.html')).href)
    guest.url = pathToFileURL(join(tempRoot, 'fake.html')).href

    const response = await new Promise<Electron.CallbackResponse>((resolve) =>
      listener()?.(
        {
          url: pathToFileURL(secretPath).href,
          resourceType: 'image',
          initiatorOrigin: 'file://',
          webContents: guest.asWebContents()
        },
        resolve
      )
    )
    expect(response).toEqual({ cancel: true })
  })

  async function reportFixture(): Promise<Record<string, string>> {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-file-root-'))
    const reportDir = join(tempRoot, 'report')
    const subDir = join(reportDir, 'sub')
    await mkdir(subDir, { recursive: true })
    const urls = {
      root: `${pathToFileURL(reportDir).href}/`,
      index: pathToFileURL(join(reportDir, 'index.html')).href,
      page: pathToFileURL(join(subDir, 'page.html')).href,
      other: pathToFileURL(join(subDir, 'other.html')).href,
      above: pathToFileURL(join(tempRoot, 'secret.html')).href,
      abovePng: pathToFileURL(join(tempRoot, 'private.png')).href
    }
    await Promise.all(
      [urls.index, urls.page, urls.other, urls.above, urls.abovePng].map((url) =>
        writeFile(new URL(url), '<html></html>')
      )
    )
    return urls
  }

  function driver(): {
    guest: FakeGuest
    load: (url: string, initiatorOrigin?: string) => Promise<boolean>
    loadImage: (url: string) => Promise<boolean>
    linkAllowed: (url: string) => boolean
  } {
    const { guest, listener } = setup()
    const ask = (details: Partial<Electron.OnBeforeRequestListenerDetails>): Promise<boolean> =>
      new Promise<Electron.CallbackResponse>((resolve) =>
        listener()?.({ ...details, webContents: guest.asWebContents() }, resolve)
      ).then((response) => response.cancel !== true)
    const load = async (url: string, initiatorOrigin?: string): Promise<boolean> => {
      guest.startNavigation(url)
      const allowed = await ask({ url, resourceType: 'mainFrame', initiatorOrigin })
      if (allowed) {
        guest.commit(url)
      }
      guest.stopLoading()
      return allowed
    }
    return {
      guest,
      load,
      loadImage: (url) => ask({ url, resourceType: 'image', initiatorOrigin: 'file://' }),
      linkAllowed: (url) => isLocalFileLinkFromLocalPage(guest.asWebContents(), url)
    }
  }

  it('lets a file page move anywhere inside the folder the user opened, and nowhere above it', async () => {
    const urls = await reportFixture()
    const { guest, load, linkAllowed } = driver()

    // The user opens report/index.html: report/ becomes the tab's local root.
    expect(await load(urls.index)).toBe(true)
    expect(await load(urls.page, 'file://')).toBe(true)
    // The breadcrumb back up to ../index.html, and the root folder itself, stay inside the root.
    expect(linkAllowed(urls.index)).toBe(true)
    expect(linkAllowed(urls.root)).toBe(true)
    expect(await load(urls.index, 'file://')).toBe(true)
    await load(urls.page, 'file://')
    // Above the root is blocked.
    expect(linkAllowed(urls.above)).toBe(false)
    expect(await load(urls.above, 'file://')).toBe(false)
    expect(await isCanonicalLocalFileLinkFromLocalPage(guest.asWebContents(), urls.page)).toBe(true)

    // A file the user opens resets the root to its folder; the page cannot widen it back.
    expect(await load(urls.other)).toBe(true)
    expect(linkAllowed(urls.index)).toBe(false)
    expect(await load(urls.index, 'file://')).toBe(false)
    expect(await load(urls.page, 'file://')).toBe(true)

    // Leaving file:// clears the root.
    guest.startNavigation('https://example.com/')
    guest.commit('https://example.com/')
    expect(linkAllowed(urls.page)).toBe(false)
  })

  // Creating symlinks needs elevation or Developer Mode on Windows.
  it.skipIf(process.platform === 'win32')(
    'blocks symlinks that escape the local root, in either direction',
    async () => {
      const urls = await reportFixture()
      const root = fileURLToPath(urls.root)
      const escapePath = join(root, 'sub', 'escape.html')
      await symlink(fileURLToPath(urls.above), escapePath)
      // An alias outside the root that points at a page inside it.
      const aliasPath = join(root, '..', 'alias.html')
      await symlink(fileURLToPath(urls.page), aliasPath)
      const escapeUrl = pathToFileURL(escapePath).href
      const { guest, load, loadImage } = driver()

      expect(await load(urls.index)).toBe(true)
      expect(await isCanonicalLocalFileLinkFromLocalPage(guest.asWebContents(), escapeUrl)).toBe(
        false
      )
      expect(await load(escapeUrl, 'file://')).toBe(false)

      // The alias resolves inside the root, but its page can't read beside the alias.
      expect(await load(pathToFileURL(aliasPath).href, 'file://')).toBe(true)
      expect(await loadImage(urls.abovePng)).toBe(false)
    }
  )
})
