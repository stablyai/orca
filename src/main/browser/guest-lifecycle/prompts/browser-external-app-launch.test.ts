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
import type * as GuestState from './browser-external-app-guest-state'
import {
  connect,
  createMockWebContents,
  sendAndReceive
} from '../../cdp/transport/cdp-ws-proxy-test-harness'

const { openExternal, handlerName, agentInjecting, frameOwner, contentsById } = vi.hoisted(() => ({
  openExternal: vi.fn(async (_url: string) => {}),
  handlerName: { current: 'Chat' },
  agentInjecting: { current: false },
  frameOwner: new Map<unknown, unknown>(),
  contentsById: new Map<number, Electron.WebContents>()
}))

vi.mock('electron', () => ({
  app: { getApplicationNameForProtocol: () => handlerName.current, getPath: () => tmpdir() },
  shell: { openExternal },
  webContents: {
    fromFrame: (frame: unknown) => frameOwner.get(frame),
    fromId: (id: number) => contentsById.get(id)
  }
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
  state: typeof GuestState
}

const LINK = 'chat://open?channel=general'
// The handler's name, as the prompt shows it: Linux reports a .desktop file id, so it names none.
const SHOWN_APP_NAME = process.platform === 'linux' ? null : 'Chat'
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the initiator reader only touches these fields.
  const mainFrame = {
    isDestroyed: () => false,
    origin: new URL(pageUrl).origin,
    parent: null
  } as unknown as Electron.WebFrameMain
  Object.assign(guest, {
    id: 100 + n,
    session,
    mainFrame,
    getURL: () => pageUrl,
    isDestroyed: () => destroyed
  })
  guests.push(guest)
  contentsById.set(guest.id, guest)
  frameOwner.set(mainFrame, guest)
  // As the browser manager does when it attaches the guest's policies.
  m.state.beginBrowserGuestAttachment(guest.id)
  const target = { browserPageId: `page-${n}`, renderer, standaloneWindow }
  // agentUsingPage is the cooldown after an agent's last command, which no click clears;
  // agentCommandRunning, a command executing now, which a click doesn't stop either.
  const live: {
    target: typeof target | null
    agentLed: boolean
    agentUsingPage: boolean
    agentCommandRunning: boolean
  } = { target, agentLed: false, agentUsingPage: false, agentCommandRunning: false }
  // As the browser manager does: the desktop user's own input ends an agent's lead.
  m.gesture.trackBrowserGuestInputGesture(guest, {
    onActivatingInput: (byAgent) => {
      live.agentLed &&= byAgent
    }
  })
  // The browser manager's view of the guest: whether an agent leads it, and where it asks.
  const manager = {
    isAgentLedGuest: () => live.agentLed,
    isAgentLeadingGuest: () => live.agentLed || live.agentUsingPage,
    isAgentCommandRunningForGuest: () => live.agentCommandRunning,
    resolvePagePromptTarget: () => live.target
  }
  const prompts = (): BrowserPagePromptRequest[] =>
    vi
      .mocked(renderer.send)
      .mock.calls.filter(([channel]) => channel === 'browser:page-prompt-requested')
      .map(([, request]) => request)
  const request = (
    source: Parameters<typeof m.launch.requestBrowserExternalAppLaunch>[0]['source']
  ) => m.launch.requestBrowserExternalAppLaunchForGuest(manager, guest, LINK, source)
  return {
    guest,
    memory,
    live,
    mainFrame,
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
      guest.emit('destroyed')
    },
    // A registration replacement detaches and re-attaches the same live guest.
    reattach: () => {
      m.state.retireBrowserGuestAttachment(guest.id)
      m.state.beginBrowserGuestAttachment(guest.id)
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
    contentsById.clear()
    m = {
      launch: await import('./browser-external-app-launch'),
      attribution: await import('./browser-external-app-attribution'),
      prompts: await import('./browser-page-prompts'),
      memory: await import('../../site-settings/permissions/browser-site-permission-memory'),
      store: await import('../../site-settings/permissions/browser-site-permission-store'),
      gesture: await import('../input/browser-guest-input-gesture'),
      state: await import('./browser-external-app-guest-state')
    }
    // As the desktop's browser manager wires it.
    m.state.resolveBrowserGuestDriveContentsWith((id) => contentsById.get(id) ?? null)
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
    const own = { origin: SITE, isRequesterMainFrame: true }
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
      isRequesterMainFrame: false
    }
    expect(
      attribute({ kind: 'will-navigate', isMainFrame: true, initiator: framed }, tabUrl)
    ).toEqual({
      origin: 'https://ads.example.net',
      site: 'https://ads.example.net',
      autoAdmissible: false
    })
    // A sandboxed frame is opaque and may be any site's: it never borrows or saves the tab's answer.
    const sandboxed = {
      origin: 'null',
      isRequesterMainFrame: true
    }
    expect(
      attribute({ kind: 'will-navigate', isMainFrame: true, initiator: sandboxed }, tabUrl)
    ).toEqual({
      origin: null,
      site: null,
      autoAdmissible: false
    })
    // Every local file shares one site, so none opens apps unasked.
    const file = { origin: 'file://', isRequesterMainFrame: true }
    expect(
      attribute({ kind: 'will-navigate', isMainFrame: true, initiator: file }, 'file:///tmp/a.html')
    ).toEqual({
      origin: null,
      site: 'file://',
      autoAdmissible: false
    })
    const plainHttp = {
      origin: 'http://chat.example.com',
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
    const destroyed = { isDestroyed: () => true, origin: SITE, parent: null }
    const throwing = {
      isDestroyed: () => false,
      get origin(): string {
        throw new Error('Render frame was disposed')
      },
      parent: null
    }
    const opener = { isDestroyed: () => false, origin: SITE, parent: null }
    frameOwner.set(opener, other)
    // A top-level frame the tab's contents report as theirs, yet not the tab's current main frame.
    const stale = { isDestroyed: () => false, origin: SITE, parent: null }
    frameOwner.set(stale, t.guest)
    // oxlint-disable typescript/consistent-type-assertions -- SAFETY: the reader only touches these fields.
    expect(read(destroyed as unknown as Electron.WebFrameMain, t.guest)).toBeNull()
    expect(read(throwing as unknown as Electron.WebFrameMain, t.guest)).toBeNull()
    expect(read(opener as unknown as Electron.WebFrameMain, t.guest)).toEqual({
      origin: SITE,
      isRequesterMainFrame: false
    })
    expect(read(stale as unknown as Electron.WebFrameMain, t.guest)).toEqual({
      origin: SITE,
      isRequesterMainFrame: false
    })
    // oxlint-enable typescript/consistent-type-assertions
    expect(read(t.mainFrame, t.guest)).toEqual({ origin: SITE, isRequesterMainFrame: true })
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
    // One prompt stays open for the page while its later attempts are refused.
    expect(t.prompts()).toHaveLength(1)
    // Opened while no app handled the link; it names the allowed site without offering to save it again.
    expect(t.prompts()[0].details).toEqual({
      appName: null,
      scheme: 'chat',
      origin: SITE,
      rememberSite: SITE,
      alreadyAllowed: true
    })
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

  it('lets a page committed right after another’s launch open the app, while each load’s retry stays one', () => {
    const t = tab(`${SITE}/a`)
    t.allow()
    t.commit()
    t.navigate()
    vi.advanceTimersByTime(100)
    // Page A tries again from the same load: one app.
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(1)

    // Page B commits within a second of A's launch and asks on its own.
    vi.advanceTimersByTime(200)
    t.commit()
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(100)
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(2)
    expect(t.prompts()).toHaveLength(0)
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

  it('lets no page driven since the desktop user’s click borrow that click', () => {
    const t = tab(`${SITE}/a`)
    t.allow()
    t.click()
    // Within the click's second, a paired device's command reaches the page, which then asks.
    m.state.noteExternalPageDelivery(t.guest, { kind: 'paired-device', deviceId: 'phone-1' })
    t.navigate()
    expect(openExternal).not.toHaveBeenCalled()
    expect(t.prompts()).toHaveLength(1)
    // The same for a proxy client, and for an agent that took the lead.
    const proxied = tab(`${SITE}/b`)
    proxied.allow()
    proxied.click()
    m.state.noteExternalPageDelivery(proxied.guest, 'cdp-proxy')
    proxied.navigate()
    const led = tab(`${SITE}/c`)
    led.allow()
    led.click()
    led.live.agentLed = true
    led.navigate()
    expect(openExternal).not.toHaveBeenCalled()
    // The desktop user's next click frees the page, and that click opens the app.
    t.click()
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(1)
  })

  it('asks on the desktop user’s click while an agent command still runs on the page', () => {
    const t = tab(`${SITE}/a`)
    t.allow()
    // An agent's command leads the page and is running; the desktop click ends the lead only.
    t.live.agentLed = true
    t.live.agentCommandRunning = true
    t.live.agentUsingPage = true
    t.click()
    expect(t.live.agentLed).toBe(false)
    // Within the click's second, the command's script sends the page to the app.
    t.navigate()
    expect(openExternal).not.toHaveBeenCalled()
    expect(t.prompts()).toHaveLength(1)
    // Once it has settled, only the cooldown is left, and the next click opens the app.
    t.live.agentCommandRunning = false
    vi.advanceTimersByTime(2_000)
    t.click()
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(1)
  })

  it('opens on the desktop user’s click during an agent’s cooldown, but not after a new mark', () => {
    const t = tab(`${SITE}/a`)
    t.allow()
    t.live.agentUsingPage = true
    // Unclicked, the page asks while an agent was just using it.
    t.navigate()
    expect(openExternal).not.toHaveBeenCalled()
    expect(t.prompts()).toHaveLength(1)
    // The desktop user's click opens the app: the cooldown alone does not block it.
    t.click()
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(1)
    // A lead taken, or a paired device's act, after the click makes the page ask again.
    vi.advanceTimersByTime(2_000)
    t.click()
    t.live.agentLed = true
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2_000)
    t.live.agentLed = false
    t.click()
    m.state.noteExternalPageDelivery(t.guest, { kind: 'paired-device', deviceId: 'phone-1' })
    t.navigate()
    // Both join the page's open question rather than opening the app.
    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(t.prompts()).toHaveLength(1)
    // Once the cooldown ends and the desktop user's click frees the page, it opens unasked.
    vi.advanceTimersByTime(2_000)
    t.click()
    t.live.agentUsingPage = false
    vi.advanceTimersByTime(2_000)
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(2)
    expect(t.prompts()).toHaveLength(1)
  })

  it('lets no opaque frame borrow or save the tab’s answer, even on the desktop user’s click', async () => {
    const sandboxed = {
      kind: 'will-navigate',
      isMainFrame: true,
      initiator: { origin: 'null', isRequesterMainFrame: false }
    } as const
    const allowed = tab(`${SITE}/a`)
    allowed.allow()
    allowed.click()
    allowed.request(sandboxed)
    expect(openExternal).not.toHaveBeenCalled()
    expect(allowed.prompts()).toHaveLength(1)
    expect(allowed.prompts()[0].details).toEqual({
      appName: SHOWN_APP_NAME,
      scheme: 'chat',
      origin: null,
      rememberSite: null,
      alreadyAllowed: false
    })

    const fresh = tab(`${SITE}/b`)
    fresh.click()
    fresh.request(sandboxed)
    await fresh.answerLatest('always')
    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(fresh.memory.get(SITE, 'external-app:chat')).toBeUndefined()
  })

  it('lets no opaque frame’s permission request borrow the tab’s answer, even on a click', () => {
    // Chromium's openExternal permission request names the frame that asked; an opaque or
    // unreadable one reaches attribution as null.
    const opaque = { kind: 'open-external-permission', requestingUrl: null } as const
    const allowed = tab(`${SITE}/a`)
    allowed.allow()
    allowed.click()
    allowed.request(opaque)
    expect(openExternal).not.toHaveBeenCalled()
    expect(allowed.prompts()).toHaveLength(1)
    expect(allowed.prompts()[0].details).toEqual({
      appName: SHOWN_APP_NAME,
      scheme: 'chat',
      origin: null,
      rememberSite: null,
      alreadyAllowed: false
    })
    // A popup opened without a referrer is still credited to the tab that opened it.
    const attribute = m.attribution.attributeBrowserExternalAppRequest
    expect(attribute({ kind: 'window-open', referrerUrl: null }, `${SITE}/a`)).toEqual({
      origin: null,
      site: SITE,
      autoAdmissible: false
    })
  })

  it('always asks for a streamed page, whatever the grant or click', () => {
    const t = tab(`${SITE}/a`)
    t.allow()
    t.live.target = null
    t.click()
    // Streamed to viewers (none here), never opened on this computer.
    m.launch.requestBrowserExternalAppLaunch({
      requester: t.guest,
      target: 'stream-viewers',
      rawUrl: LINK,
      source: {
        kind: 'will-navigate',
        isMainFrame: true,
        initiator: m.attribution.readBrowserExternalAppInitiator(t.mainFrame, t.guest)
      },
      isAgentLed: () => false,
      attachment: () => 1,
      resolveTarget: () => 'stream-viewers'
    })
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('shares one budget across partitions that use the same saved profile', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-site-permissions-'))
    try {
      m.store.configureBrowserSitePermissionStore(dir)
      const first = tab(`${SITE}/a`, { memory: 'saved', partition: 'one' })
      const second = tab(`${SITE}/b`, { memory: 'saved', partition: 'two' })
      first.allow()
      for (let i = 0; i < 3; i++) {
        first.navigate()
        vi.advanceTimersByTime(1_100)
      }
      second.navigate()
      expect(openExternal).toHaveBeenCalledTimes(3)
      expect(second.prompts()).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('asks on a page a raw CDP client reached, across re-registration, until the desktop user’s own input', async () => {
    const t = tab(`${SITE}/a`)
    t.allow()
    const {
      getURL: _getURL,
      isDestroyed: _isDestroyed,
      once: _once,
      ...cdp
    } = createMockWebContents().webContents
    Object.assign(t.guest, cdp, { getType: () => 'webview' })
    const { CdpWsProxy } = await import('../../cdp/transport/cdp-ws-proxy')
    vi.useRealTimers()
    const proxy = new CdpWsProxy(t.guest, () => () => {})
    try {
      const client = await connect(await proxy.start())
      await sendAndReceive(client, {
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression: '1' }
      })
      client.close()
    } finally {
      await proxy.stop()
      vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    }
    t.navigate()
    expect(openExternal).not.toHaveBeenCalled()
    t.reattach()
    vi.advanceTimersByTime(1_100)
    t.navigate()
    expect(openExternal).not.toHaveBeenCalled()
    // A paired viewer's relayed click arrives injected, like an agent's, and does not count.
    t.click({ byAgent: true })
    vi.advanceTimersByTime(1_100)
    t.navigate()
    expect(openExternal).not.toHaveBeenCalled()
    t.click()
    vi.advanceTimersByTime(1_100)
    t.navigate()
    expect(openExternal).toHaveBeenCalledTimes(1)
  })

  it('starts a tab an agent or a driven page opened marked, until the desktop user’s own input there', () => {
    const plain = tab(`${SITE}/plain`)
    expect(m.state.newTabDrive(plain.guest, false)).toBeNull()

    // As the browser manager does: name the tab before the renderer creates it, adopt it as it registers.
    const driven = tab(`${SITE}/driven`)
    m.state.noteCdpProxyPageCommand(driven.guest)
    const opens = [
      m.state.expectBrowserPageDrive(m.state.newTabDrive(driven.guest, false)!),
      m.state.expectBrowserPageDrive(m.state.newTabDrive(plain.guest, true)!),
      // A tab an agent created through the runtime, under the page id it asked for.
      m.state.expectBrowserPageDrive({ agentOpened: true, cdpProxy: false }, 'agent-page')
    ]
    expect(opens[2]).toBe('agent-page')
    for (const pageId of opens) {
      if (pageId === null) {
        throw new Error('a tab with room in the table was refused')
      }
      const opened = tab(`${SITE}/landing`)
      opened.allow()
      m.state.adoptBrowserPageDrive(pageId, opened.guest)
      opened.navigate()
      expect(openExternal).not.toHaveBeenCalled()
      expect(opened.prompts()).toHaveLength(1)
    }

    // A page a paired server places here is marked as it attaches, before it registers or loads.
    const hosted = tab(`${SITE}/hosted`)
    hosted.allow()
    m.state.noteRemotelyDrivenBrowserPage(hosted.guest)
    hosted.navigate()
    expect(openExternal).not.toHaveBeenCalled()

    hosted.click()
    vi.advanceTimersByTime(1_100)
    hosted.navigate()
    expect(openExternal).toHaveBeenCalledTimes(1)
    // The server navigating or automating it again marks it again.
    m.state.noteRemotelyDrivenBrowserPage(hosted.guest.id)
    vi.advanceTimersByTime(1_100)
    hosted.navigate()
    expect(openExternal).toHaveBeenCalledTimes(1)
  })

  it('never drops a pending tab’s mark to make room, refusing new driven tabs instead', async () => {
    const expectations = await import('./browser-page-drive-expectations')
    const drive = { agentOpened: true, cdpProxy: false }
    expect(m.state.expectBrowserPageDrive(drive, 'oldest')).toBe('oldest')
    for (let i = 1; i < expectations.MAX_EXPECTED_BROWSER_PAGES; i++) {
      expect(m.state.expectBrowserPageDrive(drive)).not.toBeNull()
    }
    expect(m.state.expectBrowserPageDrive(drive)).toBeNull()
    expect(m.state.expectBrowserPageDrive(drive, 'one-more')).toBeNull()
    // Naming a pending page again updates it in place.
    expect(m.state.expectBrowserPageDrive({ agentOpened: false, cdpProxy: true }, 'oldest')).toBe(
      'oldest'
    )

    const oldest = tab(`${SITE}/oldest`)
    oldest.allow()
    m.state.adoptBrowserPageDrive('oldest', oldest.guest)
    oldest.navigate()
    expect(openExternal).not.toHaveBeenCalled()
    expect(oldest.prompts()).toHaveLength(1)
    expect(m.state.browserGuestDrive(oldest.guest)).toEqual({ agentOpened: true, cdpProxy: true })
    // Its registration freed a slot.
    expect(m.state.expectBrowserPageDrive(drive, 'one-more')).toBe('one-more')
  })

  it('clears a mark when the page that holds it is destroyed, not a popup of it', async () => {
    const ownership =
      await import('../../routing/guest-authority/browser-route-guest-popup-ownership')
    // A popup window keeps its inherited mark only as long as it lives.
    const opener = tab(`${SITE}/opener`)
    const popup = tab(`${SITE}/popup`, { standaloneWindow: true })
    m.state.noteCdpProxyPageCommand(opener.guest)
    m.state.inheritBrowserGuestDrive(opener.guest, popup.guest)
    expect(m.state.browserGuestDrive(popup.guest)).not.toBeNull()
    popup.destroy()
    expect(m.state.browserGuestDrive(popup.guest)).toBeNull()
    expect(m.state.browserGuestDrive(opener.guest)).not.toBeNull()

    // A route popup marks the page that opened it, which keeps the mark past the popup's closing.
    const owner = tab(`${SITE}/owner`)
    const routePopup = tab(`${SITE}/route-popup`)
    ownership.registerBrowserRouteGuestPopup({
      popupWebContentsId: routePopup.guest.id,
      openerWebContentsId: owner.guest.id
    })
    m.state.noteCdpProxyPageCommand(routePopup.guest)
    expect(m.state.browserGuestDrive(owner.guest)).toEqual({ agentOpened: false, cdpProxy: true })
    routePopup.destroy()
    ownership.releaseBrowserRouteGuestPopup(routePopup.guest.id)
    expect(m.state.browserGuestDrive(owner.guest)).not.toBeNull()
    owner.destroy()
    expect(m.state.browserGuestDrive(owner.guest)).toBeNull()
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
      ['retired and re-attached', (t) => t.reattach(), 0],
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
    m.state.retireBrowserGuestAttachment(clicked.guest.id)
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
