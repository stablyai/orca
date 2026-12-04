import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { BrowserPagePromptRequest } from '../../../../shared/browser/prompts/browser-page-prompt'
import type * as Launch from './browser-external-app-launch'
import type * as Attribution from './browser-external-app-attribution'
import type * as Prompts from './browser-page-prompts'
import type * as Memory from '../../site-settings/permissions/browser-site-permission-memory'
import type * as Store from '../../site-settings/permissions/browser-site-permission-store'
import type * as Gesture from '../input/browser-guest-input-gesture'

const { openExternal, handlerName, agentInjecting, frameOwner } = vi.hoisted(() => ({
  openExternal: vi.fn(async (_url: string) => {}),
  handlerName: { current: 'Chat' },
  agentInjecting: { current: false },
  frameOwner: new Map<unknown, unknown>()
}))

vi.mock('electron', () => ({
  app: { getApplicationNameForProtocol: () => handlerName.current, getPath: () => tmpdir() },
  shell: { openExternal },
  webContents: { fromFrame: (frame: unknown) => frameOwner.get(frame) }
}))

vi.mock('../../cdp/input/agent-input-injection', () => ({
  isAgentInjectingInput: () => agentInjecting.current
}))

type MockContents = Electron.WebContents & EventEmitter
type Modules = {
  launch: typeof Launch
  attribution: typeof Attribution
  prompts: typeof Prompts
  memory: typeof Memory
  store: typeof Store
  gesture: typeof Gesture
}

const LINK = 'chat://open?channel=general'
const SITE = 'https://chat.example.com'
let m: Modules
let guests: MockContents[] = []

function tab(
  pageUrl: string,
  {
    memory: memoryKind = 'session',
    partition,
    standaloneWindow = false
  }: { memory?: 'session' | 'saved'; partition?: string; standaloneWindow?: boolean } = {}
) {
  const n = guests.length
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prompts only read id, isDestroyed and send.
  const renderer = new EventEmitter() as MockContents
  Object.assign(renderer, { id: 1000 + n, isDestroyed: () => false, send: vi.fn() })
  const session = {}
  const memory =
    memoryKind === 'session'
      ? m.memory.sessionBrowserSitePermissions(partition ?? `partition-${n}`)
      : m.memory.savedBrowserSitePermissions('profile-1')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: memory is keyed by session identity only.
  m.memory.registerBrowserSessionSitePermissions(session as Electron.Session, memory)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launches read id, session, getURL, isDestroyed and input events.
  const guest = new EventEmitter() as MockContents
  let destroyed = false
  Object.assign(guest, {
    id: 100 + n,
    session,
    getURL: () => pageUrl,
    isDestroyed: () => destroyed
  })
  guests.push(guest)
  m.gesture.trackBrowserGuestInputGesture(guest)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the initiator reader only touches these fields.
  const mainFrame = {
    isDestroyed: () => false,
    origin: new URL(pageUrl).origin,
    url: pageUrl,
    parent: null
  } as unknown as Electron.WebFrameMain
  frameOwner.set(mainFrame, guest)
  const target = { browserPageId: `page-${n}`, renderer, standaloneWindow }
  const live: { attachment: number | undefined; target: typeof target | null; agentLed: boolean } =
    { attachment: 1, target, agentLed: false }
  const prompts = (): BrowserPagePromptRequest[] =>
    vi
      .mocked(renderer.send)
      .mock.calls.filter(([channel]) => channel === 'browser:page-prompt-requested')
      .map(([, request]) => request)
  const request = (
    source: Parameters<typeof m.launch.requestBrowserExternalAppLaunch>[0]['source']
  ) =>
    m.launch.requestBrowserExternalAppLaunch({
      requester: guest,
      target,
      rawUrl: LINK,
      source,
      isAgentLed: () => live.agentLed,
      attachment: () => live.attachment,
      resolveTarget: () => live.target
    })
  return {
    guest,
    memory,
    live,
    prompts,
    allow: (site = SITE) => memory.set(site, ['external-app:chat'], 'allow'),
    // The page's own main-frame script sets location to the app link.
    navigate: () =>
      request({
        kind: 'will-navigate',
        isMainFrame: true,
        initiator: m.attribution.readBrowserExternalAppInitiator(mainFrame, guest)
      }),
    request,
    click: ({ byAgent = false } = {}) => {
      agentInjecting.current = byAgent
      guest.emit('before-mouse-event', {}, { type: 'mouseDown' })
      agentInjecting.current = false
    },
    commit: () => m.launch.noteBrowserGuestMainFrameCommitted(guest),
    destroy: () => {
      destroyed = true
    },
    answerLatest: (answer: unknown) =>
      m.prompts.respondToBrowserPagePrompt(renderer, {
        requestId: prompts().at(-1)!.requestId,
        answer
      })
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
}

describe('external app launches from a saved "Always allow"', () => {
  beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    openExternal.mockReset()
    openExternal.mockResolvedValue(undefined)
    handlerName.current = 'Chat'
    frameOwner.clear()
    m = {
      launch: await import('./browser-external-app-launch'),
      attribution: await import('./browser-external-app-attribution'),
      prompts: await import('./browser-page-prompts'),
      memory: await import('../../site-settings/permissions/browser-site-permission-memory'),
      store: await import('../../site-settings/permissions/browser-site-permission-store'),
      gesture: await import('../input/browser-guest-input-gesture')
    }
  })

  afterEach(() => {
    vi.advanceTimersByTime(m.prompts.BROWSER_PAGE_PROMPT_TIMEOUT_MS)
    for (const guest of guests.splice(0)) {
      guest.emit('destroyed')
    }
    guests = []
    vi.useRealTimers()
  })

  it('credits only a live tuple-origin main frame of the requesting tab for unasked launches', () => {
    const attribute = m.attribution.attributeBrowserExternalAppRequest
    const own = { origin: SITE, url: `${SITE}/archives/1`, isRequesterMainFrame: true }
    const tabUrl = `${SITE}/archives/1`
    expect(attribute({ kind: 'will-navigate', isMainFrame: true, initiator: own }, tabUrl)).toEqual(
      {
        origin: SITE,
        site: SITE,
        autoAdmissible: true
      }
    )
    // A redirect to the app, even one the page itself started, keeps asking.
    expect(attribute({ kind: 'will-redirect', initiator: own }, tabUrl)).toEqual({
      origin: SITE,
      site: SITE,
      autoAdmissible: false
    })
    // A cross-origin iframe navigating the top window, or another window driving this one.
    const framed = {
      origin: 'https://ads.example.net',
      url: 'https://ads.example.net/x',
      isRequesterMainFrame: false
    }
    expect(
      attribute({ kind: 'will-navigate', isMainFrame: true, initiator: framed }, tabUrl)
    ).toEqual({
      origin: 'https://ads.example.net',
      site: 'https://ads.example.net',
      autoAdmissible: false
    })
    // A sandboxed frame is opaque whatever its URL: it may ask under the tab's site, never unasked.
    const sandboxed = {
      origin: 'null',
      url: 'https://ads.example.net/x',
      isRequesterMainFrame: true
    }
    expect(
      attribute({ kind: 'will-navigate', isMainFrame: true, initiator: sandboxed }, tabUrl)
    ).toEqual({
      origin: null,
      site: SITE,
      autoAdmissible: false
    })
    // Every local file shares one site, so none opens apps unasked.
    const file = { origin: 'file://', url: 'file:///tmp/a.html', isRequesterMainFrame: true }
    expect(
      attribute({ kind: 'will-navigate', isMainFrame: true, initiator: file }, 'file:///tmp/a.html')
    ).toEqual({
      origin: null,
      site: 'file://',
      autoAdmissible: false
    })
    const plainHttp = {
      origin: 'http://chat.example.com',
      url: 'http://chat.example.com/',
      isRequesterMainFrame: true
    }
    expect(
      attribute(
        { kind: 'will-navigate', isMainFrame: true, initiator: plainHttp },
        'http://chat.example.com/'
      )
    ).toEqual({
      origin: 'http://chat.example.com',
      site: null,
      autoAdmissible: false
    })
    const loopback = {
      origin: 'http://localhost:3000',
      url: 'http://localhost:3000/',
      isRequesterMainFrame: true
    }
    expect(
      attribute(
        { kind: 'will-navigate', isMainFrame: true, initiator: loopback },
        'http://localhost:3000/'
      ).autoAdmissible
    ).toBe(true)
    // A load the browser started has no page to credit.
    expect(attribute({ kind: 'will-redirect', initiator: null }, tabUrl)).toEqual({
      origin: null,
      site: null,
      autoAdmissible: false
    })
    expect(attribute({ kind: 'window-open', referrerUrl: `${SITE}/` }, tabUrl).autoAdmissible).toBe(
      false
    )
    expect(
      attribute({ kind: 'open-external-permission', requestingUrl: `${SITE}/` }, tabUrl)
        .autoAdmissible
    ).toBe(false)
  })

  it('reads a frame that is gone, unreadable or in another window as not the tab itself', () => {
    const t = tab(`${SITE}/a`)
    const other = new EventEmitter()
    const read = m.attribution.readBrowserExternalAppInitiator
    const destroyed = { isDestroyed: () => true, origin: SITE, url: SITE, parent: null }
    const throwing = {
      isDestroyed: () => false,
      get origin(): string {
        throw new Error('Render frame was disposed')
      },
      url: SITE,
      parent: null
    }
    const opener = { isDestroyed: () => false, origin: SITE, url: `${SITE}/opener`, parent: null }
    frameOwner.set(opener, other)
    // oxlint-disable typescript/consistent-type-assertions -- SAFETY: the reader only touches these fields.
    expect(read(destroyed as unknown as Electron.WebFrameMain, t.guest)).toBeNull()
    expect(read(throwing as unknown as Electron.WebFrameMain, t.guest)).toBeNull()
    expect(read(opener as unknown as Electron.WebFrameMain, t.guest)?.isRequesterMainFrame).toBe(
      false
    )
    // oxlint-enable typescript/consistent-type-assertions
    expect(read(null, t.guest)).toBeNull()
  })

  it('opens an allowed app as the page loads, within a burst of 3 then 1 per 20 s, and asks otherwise', async () => {
    const t = tab(`${SITE}/archives/1`, { partition: 'shared' })
    t.allow()
    for (let i = 0; i < 5; i++) {
      t.navigate()
      vi.advanceTimersByTime(1_100)
    }
    expect(openExternal).toHaveBeenCalledTimes(3)
    expect(t.prompts()).toHaveLength(1)

    // A reload loop in a sibling tab shares the site's budget.
    const sibling = tab(`${SITE}/archives/2`, { partition: 'shared' })
    sibling.navigate()
    expect(openExternal).toHaveBeenCalledTimes(3)

    vi.advanceTimersByTime(20_000)
    sibling.navigate()
    expect(openExternal).toHaveBeenCalledTimes(4)
    // Partial refill is kept, not granted early.
    vi.advanceTimersByTime(10_000)
    sibling.navigate()
    expect(openExternal).toHaveBeenCalledTimes(4)
    vi.advanceTimersByTime(10_000)
    sibling.navigate()
    expect(openExternal).toHaveBeenCalledTimes(5)
  })

  it('spends the budget even when no app handles the link, so retries cannot run unbounded', () => {
    const t = tab(`${SITE}/a`)
    t.allow()
    handlerName.current = ''
    for (let i = 0; i < 3; i++) {
      t.navigate()
      vi.advanceTimersByTime(1_100)
    }
    handlerName.current = 'Chat'
    t.navigate()
    expect(openExternal).not.toHaveBeenCalled()
    expect(t.prompts().length).toBeGreaterThan(0)
  })

  it('never hands a site still owed tokens a fresh burst when many allowed sites overflow the budget', () => {
    const tabs = Array.from({ length: 257 }, (_, i) => {
      const site = `https://s${i}.example.com`
      const t = tab(`${site}/`)
      t.allow(site)
      return t
    })
    for (const t of tabs.slice(0, 256)) {
      t.navigate()
    }
    expect(openExternal).toHaveBeenCalledTimes(256)
    // Every remembered site is still owed tokens, so the new one asks.
    tabs[256].navigate()
    expect(openExternal).toHaveBeenCalledTimes(256)
    expect(tabs[256].prompts()).toHaveLength(1)
    // Once one refills it can make room.
    vi.advanceTimersByTime(60_000)
    tabs[256].navigate()
    expect(openExternal).toHaveBeenCalledTimes(257)
  })

  it('opens one app when a page retries right after Always or an unasked launch, but honors a new click', async () => {
    const t = tab(`${SITE}/a`)
    t.navigate()
    await t.answerLatest('always')
    expect(openExternal).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(100)
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(t.prompts()).toHaveLength(1)

    vi.advanceTimersByTime(2_000)
    t.navigate()
    // Same tick: the page's second attempt from one load.
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(300)
    t.click()
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(3)
    expect(t.prompts()).toHaveLength(1)
  })

  it('asks on agent-driven tabs and standalone popups, while the desktop user’s click still opens', () => {
    const t = tab(`${SITE}/a`)
    t.allow()
    t.live.agentLed = true
    t.navigate()
    expect(openExternal).not.toHaveBeenCalled()
    expect(t.prompts()).toHaveLength(1)
    t.click({ byAgent: true })
    t.navigate()
    expect(openExternal).not.toHaveBeenCalled()
    t.click()
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(1)

    const popup = tab(`${SITE}/popup`, { standaloneWindow: true })
    popup.allow()
    popup.navigate()
    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(popup.prompts()).toHaveLength(1)
  })

  it('opens on a fresh click when the budget is spent, and asks again once the grant is removed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-site-permissions-'))
    try {
      m.store.configureBrowserSitePermissionStore(dir)
      const t = tab(`${SITE}/a`, { memory: 'saved' })
      t.allow()
      for (let i = 0; i < 4; i++) {
        t.navigate()
        vi.advanceTimersByTime(1_100)
      }
      expect(openExternal).toHaveBeenCalledTimes(3)
      t.click()
      t.navigate()
      expect(openExternal).toHaveBeenCalledTimes(4)

      m.store.setBrowserSitePermissionDecisions('profile-1', SITE, ['external-app:chat'], null)
      vi.advanceTimersByTime(60_000)
      t.navigate()
      vi.advanceTimersByTime(1_100)
      t.click()
      t.navigate()
      expect(openExternal).toHaveBeenCalledTimes(4)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('asks after a failed launch only while the same page, attachment and window remain', async () => {
    const failing = async (): Promise<void> => {
      throw new Error('no app')
    }
    const cases: [string, (t: ReturnType<typeof tab>) => void, number][] = [
      ['unchanged', () => {}, 1],
      ['committed another page', (t) => t.commit(), 0],
      ['closed', (t) => t.destroy(), 0],
      ['retired and re-attached', (t) => (t.live.attachment = 2), 0],
      ['unregistered', (t) => (t.live.target = null), 0]
    ]
    for (const [, change, expectedPrompts] of cases) {
      openExternal.mockImplementationOnce(failing)
      const t = tab(`${SITE}/a`)
      t.allow()
      t.navigate()
      change(t)
      await settle()
      expect(t.prompts()).toHaveLength(expectedPrompts)
    }
    // A click's launch is guarded the same way.
    openExternal.mockImplementationOnce(failing)
    const clicked = tab(`${SITE}/b`)
    clicked.allow()
    clicked.click()
    clicked.navigate()
    clicked.live.attachment = undefined
    await settle()
    expect(clicked.prompts()).toHaveLength(0)
  })

  it('refuses web and script schemes outright', () => {
    const t = tab(`${SITE}/a`)
    t.allow()
    for (const rawUrl of [
      'javascript:alert(1)',
      'https://chat.example.com/',
      'file:///etc/hosts'
    ]) {
      expect(
        m.launch.requestBrowserExternalAppLaunch({
          requester: t.guest,
          target: { browserPageId: 'page-x', renderer: t.guest },
          rawUrl,
          source: { kind: 'will-navigate', isMainFrame: true, initiator: null },
          isAgentLed: () => false,
          attachment: () => 1,
          resolveTarget: () => null
        })
      ).toBe(false)
    }
    expect(openExternal).not.toHaveBeenCalled()
  })
})
