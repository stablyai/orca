import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Session } from 'electron'
import type * as GuardModule from '../partition-policies/browser-session-file-protocol-guard'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Lets a test hold one load's root lookup open while a later load's finishes.
const rootLookup = vi.hoisted(() => {
  const state: { hold: null | ((url: string) => Promise<void> | null) } = { hold: null }
  return state
})
vi.mock('../partition-policies/browser-session-file-protocol-guard', async (importOriginal) => {
  const guard = await importOriginal<typeof GuardModule>()
  return {
    ...guard,
    resolveLocalRootForFileUrl: async (url: string) => {
      await rootLookup.hold?.(url)
      return guard.resolveLocalRootForFileUrl(url)
    }
  }
})
import {
  isLocalFileLinkFromLocalPage,
  openLocalFileLinkAfterCheck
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
  rootLookup.hold = null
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
    await mkdir(join(reportDir, 'sub'), { recursive: true })
    await mkdir(join(reportDir, 'assets'))
    const urls = {
      rootPath: reportDir,
      root: `${pathToFileURL(reportDir).href}/`,
      rootSlashless: pathToFileURL(reportDir).href,
      index: pathToFileURL(join(reportDir, 'index.html')).href,
      page: pathToFileURL(join(reportDir, 'sub', 'page.html')).href,
      other: pathToFileURL(join(reportDir, 'sub', 'other.html')).href,
      style: pathToFileURL(join(reportDir, 'assets', 'style.css')).href,
      above: pathToFileURL(join(tempRoot, 'secret.html')).href,
      abovePng: pathToFileURL(join(tempRoot, 'private.png')).href
    }
    await Promise.all(
      [urls.index, urls.page, urls.other, urls.style, urls.above, urls.abovePng].map((url) =>
        writeFile(new URL(url), '<html></html>')
      )
    )
    return urls
  }

  function driver(): {
    guest: FakeGuest
    load: (url: string, initiatorOrigin?: string, committedUrl?: string) => Promise<boolean>
    loadAsset: (url: string) => Promise<boolean>
    linkAllowed: (url: string) => boolean
    openAsTab: (url: string, whileChecking?: () => void) => Promise<string>
    ask: (details: Partial<Electron.OnBeforeRequestListenerDetails>) => Promise<boolean>
  } {
    const { guest, listener } = setup()
    const ask = (details: Partial<Electron.OnBeforeRequestListenerDetails>): Promise<boolean> =>
      new Promise<Electron.CallbackResponse>((resolve) =>
        listener()?.({ ...details, webContents: guest.asWebContents() }, resolve)
      ).then((response) => response.cancel !== true)
    const load = async (
      url: string,
      initiatorOrigin?: string,
      committedUrl = url
    ): Promise<boolean> => {
      guest.startNavigation(url)
      const allowed = await ask({ url, resourceType: 'mainFrame', initiatorOrigin })
      if (allowed) {
        guest.commit(committedUrl)
      }
      guest.stopLoading()
      return allowed
    }
    const openAsTab = async (url: string, whileChecking?: () => void): Promise<string> => {
      let outcome = 'nothing'
      const checked = openLocalFileLinkAfterCheck(guest.asWebContents(), url, {
        open: (canonicalUrl) => (outcome = `open ${canonicalUrl}`),
        reportBlocked: () => (outcome = 'blocked'),
        isOwnerCurrent: () => true
      })
      whileChecking?.()
      await checked
      return outcome
    }
    return {
      guest,
      load,
      loadAsset: (url) => ask({ url, resourceType: 'stylesheet', initiatorOrigin: 'file://' }),
      linkAllowed: (url) => isLocalFileLinkFromLocalPage(guest.asWebContents(), url),
      openAsTab,
      ask
    }
  }

  it('lets a file page move anywhere inside the folder the user opened, and nowhere above it', async () => {
    const urls = await reportFixture()
    const { guest, load, loadAsset, linkAllowed, openAsTab } = driver()

    // The user opens report/index.html: report/ becomes the tab's local root.
    expect(await load(urls.index)).toBe(true)
    expect(await load(urls.page, 'file://')).toBe(true)
    // A subfolder page's shared ../assets, its ../index.html breadcrumb and the root itself.
    expect(await loadAsset(urls.style)).toBe(true)
    expect(linkAllowed(urls.index)).toBe(true)
    expect(linkAllowed(urls.root)).toBe(true)
    expect(await load(urls.index, 'file://')).toBe(true)
    await load(urls.page, 'file://')
    // Above the root is blocked.
    expect(linkAllowed(urls.above)).toBe(false)
    expect(await load(urls.above, 'file://')).toBe(false)
    expect(await loadAsset(urls.abovePng)).toBe(false)
    // A new tab opens the canonical URL, keeping search and hash.
    expect(await openAsTab(`${urls.index}?q=1#top`)).toMatch(
      /^open file:.*\/report\/index\.html\?q=1#top$/
    )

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

  it('roots a slashless directory URL at the directory, committed as-is or with a slash', async () => {
    const urls = await reportFixture()
    const direct = driver()
    expect(await direct.load(urls.rootSlashless)).toBe(true)
    expect(direct.linkAllowed(urls.index)).toBe(true)
    expect(direct.linkAllowed(urls.above)).toBe(false)

    // A wider earlier root is replaced even when the commit gains a trailing slash.
    const redirected = driver()
    expect(await redirected.load(urls.above)).toBe(true)
    expect(redirected.linkAllowed(urls.index)).toBe(true)
    expect(await redirected.load(urls.rootSlashless, undefined, urls.root)).toBe(true)
    expect(redirected.linkAllowed(urls.above)).toBe(false)
  })

  it('drops a new-tab link when the tab navigates while the check runs', async () => {
    const urls = await reportFixture()
    const { guest, load, openAsTab } = driver()
    expect(await load(urls.index)).toBe(true)
    expect(
      await openAsTab(urls.page, () => {
        guest.startNavigation('https://example.com/')
        guest.commit('https://example.com/')
      })
    ).toBe('nothing')
  })

  // Creating symlinks needs elevation or Developer Mode on Windows.
  it.skipIf(process.platform === 'win32')(
    'blocks symlinks that escape the local root, in either direction',
    async () => {
      const urls = await reportFixture()
      const escapePath = join(urls.rootPath, 'sub', 'escape.html')
      await symlink(fileURLToPath(urls.above), escapePath)
      // An alias outside the root that points at a page inside it.
      const aliasPath = join(urls.rootPath, '..', 'alias.html')
      await symlink(fileURLToPath(urls.page), aliasPath)
      const escapeUrl = pathToFileURL(escapePath).href
      const { load, loadAsset, openAsTab } = driver()

      expect(await load(urls.index)).toBe(true)
      // New tabs and downloads both act only through the checked open.
      expect(await openAsTab(escapeUrl)).toBe('blocked')
      expect(await load(escapeUrl, 'file://')).toBe(false)

      // The alias resolves inside the root, but its page can't read beside the alias.
      expect(await load(pathToFileURL(aliasPath).href, 'file://')).toBe(true)
      expect(await loadAsset(urls.abovePng)).toBe(false)
    }
  )

  it('keeps the root of the newest user-opened file when an older load resolves later', async () => {
    const urls = await reportFixture()
    const { guest, load, linkAllowed, ask } = driver()
    // A wider root from an earlier file.
    expect(await load(urls.above)).toBe(true)
    expect(linkAllowed(urls.index)).toBe(true)

    // The user reopens the wider file, then opens the report before the first lookup finishes.
    let finishSlowLookup = (): void => {}
    rootLookup.hold = (url) =>
      url === urls.above ? new Promise<void>((resolve) => (finishSlowLookup = resolve)) : null
    const userLoad = (url: string): Promise<boolean> => ask({ url, resourceType: 'mainFrame' })
    guest.startNavigation(urls.above)
    const slow = userLoad(urls.above)
    guest.startNavigation(urls.index)
    await userLoad(urls.index)
    finishSlowLookup()
    await slow
    guest.commit(urls.index)
    guest.stopLoading()

    expect(linkAllowed(urls.above)).toBe(false)
  })
})
