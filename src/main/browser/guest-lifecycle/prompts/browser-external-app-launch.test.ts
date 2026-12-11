import { EventEmitter } from 'node:events'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

import { BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN } from '../../../../shared/browser/site-settings/browser-site-permission'
import type { BrowserSitePermissionMemory } from '../../site-settings/permissions/browser-site-permission-memory'
import { trackBrowserGuestInputGesture } from '../input/browser-guest-input-gesture'
import { isStartedByTopDocument } from '../manager/navigation/browser-main-frame-navigation'
import {
  noteBrowserStartedLoadCommitted,
  requestBrowserExternalAppLaunch
} from './browser-external-app-launch'
import { openBrowserPagePrompt, type BrowserPagePromptTarget } from './browser-page-prompts'
import type * as PagePrompts from './browser-page-prompts'

const mocks = vi.hoisted(() => ({
  appName: vi.fn((_url: string) => 'Chat'),
  openExternal: vi.fn(async (_url: string) => {}),
  memory: new Map<string, string>()
}))

vi.mock('electron', () => ({
  app: { getApplicationNameForProtocol: mocks.appName },
  shell: { openExternal: mocks.openExternal }
}))

vi.mock('../../site-settings/permissions/browser-site-permission-memory', () => ({
  browserSessionSitePermissions: (): BrowserSitePermissionMemory => ({
    get: (origin, permission) =>
      mocks.memory.get(`${origin} ${permission}`) === 'allow' ? 'allow' : undefined,
    set: (origin, permissions, decision) => {
      for (const permission of permissions) {
        mocks.memory.set(`${origin} ${permission}`, decision)
      }
    }
  })
}))

vi.mock('./browser-page-prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof PagePrompts>()),
  openBrowserPagePrompt: vi.fn(() => 'prompting')
}))

const SITE = 'https://chat.example'
const LINK = 'chat://open?team=1'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prompt opener is mocked, so the target is only compared against 'stream-viewers'.
const TAB = { browserPageId: 'tab-1' } as unknown as BrowserPagePromptTarget
const prompt = vi.mocked(openBrowserPagePrompt)

let nextGuestId = 1

function mockGuest(topOrigin = SITE, url = `${SITE}/landing`): Electron.WebContents {
  const guest = new EventEmitter()
  Object.assign(guest, {
    id: nextGuestId++,
    session: {},
    isDestroyed: () => false,
    getURL: () => url,
    mainFrame: { origin: topOrigin, isDestroyed: () => false, frameTreeNodeId: 1 }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch gate and gesture tracker only use the members mocked above.
  return guest as unknown as Electron.WebContents
}

function ask(
  guest: Electron.WebContents,
  options: Partial<Parameters<typeof requestBrowserExternalAppLaunch>[0]> = {}
): boolean {
  return requestBrowserExternalAppLaunch({
    requester: guest,
    target: TAB,
    rawUrl: LINK,
    requestingUrl: () => guest.getURL(),
    unattended: true,
    ...options
  })
}

function click(guest: Electron.WebContents, type: 'mouseDown' | 'mouseUp' = 'mouseDown'): void {
  guest.emit('before-mouse-event', {}, { type })
}

function allow(site = SITE): void {
  mocks.memory.set(`${site} external-app:chat`, 'allow')
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  mocks.memory.clear()
  mocks.appName.mockClear()
  mocks.appName.mockImplementation(() => 'Chat')
  mocks.openExternal.mockClear()
  mocks.openExternal.mockImplementation(async () => {})
  prompt.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('remembered "always allow" for external app links', () => {
  it('opens the app without a click when the landing page redirects on load', () => {
    allow()
    const guest = mockGuest()

    expect(ask(guest)).toBe(true)

    expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(LINK)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('drops a page retry in the same document without launching or asking again', () => {
    allow()
    const guest = mockGuest()

    ask(guest)
    vi.advanceTimersByTime(3_000)
    expect(ask(guest)).toBe(true)
    expect(ask(guest)).toBe(true)

    expect(mocks.openExternal).toHaveBeenCalledTimes(1)
    expect(prompt).not.toHaveBeenCalled()
    // The blocking OS handler lookup ran for the launch only.
    expect(mocks.appName).toHaveBeenCalledTimes(1)
  })

  it('restores the launch after a browser-started load or new input, not a page reload', () => {
    allow()
    const guest = mockGuest()
    trackBrowserGuestInputGesture(guest)
    ask(guest)

    // A page that reloads itself commits a load the browser did not start.
    vi.advanceTimersByTime(5_000)
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledTimes(1)

    noteBrowserStartedLoadCommitted(guest)
    ask(guest)
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledTimes(2)

    // Input restores it too, even once the click itself is no longer fresh.
    vi.advanceTimersByTime(10)
    click(guest)
    vi.advanceTimersByTime(5_000)
    ask(guest)
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledTimes(3)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('opens one app per click and keeps a real click usable right after an unasked launch', () => {
    allow()
    const guest = mockGuest()
    trackBrowserGuestInputGesture(guest)
    ask(guest)

    vi.advanceTimersByTime(200)
    click(guest)
    ask(guest, { unattended: false })
    expect(mocks.openExternal).toHaveBeenCalledTimes(2)

    // The click's release and the page's later retries buy nothing more.
    vi.advanceTimersByTime(100)
    click(guest, 'mouseUp')
    ask(guest)
    vi.advanceTimersByTime(5_000)
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledTimes(2)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('allows a browser-started load to open the app while the previous click is still spent', () => {
    allow()
    const guest = mockGuest()
    trackBrowserGuestInputGesture(guest)
    click(guest)
    ask(guest, { unattended: false })

    vi.advanceTimersByTime(200)
    noteBrowserStartedLoadCommitted(guest)
    vi.advanceTimersByTime(100)
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(10)
    click(guest, 'mouseUp')
    ask(guest, { unattended: false })
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledTimes(2)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('restores the unattended launch after a key press inside the click dedupe window', () => {
    allow()
    const guest = mockGuest()
    trackBrowserGuestInputGesture(guest)

    vi.setSystemTime(10_000)
    click(guest)
    ask(guest, { unattended: false })
    expect(mocks.openExternal).toHaveBeenCalledTimes(1)

    vi.setSystemTime(10_500)
    guest.emit('input-event', {}, { type: 'keyDown' })
    vi.setSystemTime(12_000)
    ask(guest)

    expect(mocks.openExternal).toHaveBeenCalledTimes(2)
    expect(prompt).not.toHaveBeenCalled()
  })

  it.each([
    ['mouse release', 'before-mouse-event', { type: 'mouseDown' }, { type: 'mouseUp' }],
    ['character input', 'input-event', { type: 'rawKeyDown' }, { type: 'char' }],
    [
      'key repeat',
      'input-event',
      { type: 'keyDown' },
      { type: 'keyDown', modifiers: ['isautorepeat'] }
    ]
  ])(
    'keeps unattended credit spent after %s from the original gesture',
    (_, event, press, followup) => {
      allow()
      const guest = mockGuest()
      trackBrowserGuestInputGesture(guest)

      vi.setSystemTime(9_990)
      guest.emit(event, {}, press)
      vi.setSystemTime(10_000)
      ask(guest, { unattended: false })
      expect(mocks.openExternal).toHaveBeenCalledTimes(1)

      vi.setSystemTime(10_100)
      guest.emit(event, {}, followup)
      vi.setSystemTime(12_000)
      ask(guest)

      expect(mocks.openExternal).toHaveBeenCalledTimes(1)
      expect(prompt).not.toHaveBeenCalled()
    }
  )

  it('keeps a held key spent after an unattended launch', () => {
    allow()
    const guest = mockGuest()
    trackBrowserGuestInputGesture(guest)

    vi.setSystemTime(8_000)
    guest.emit('input-event', {}, { type: 'keyDown' })
    vi.setSystemTime(10_000)
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(LINK)

    vi.setSystemTime(10_100)
    guest.emit('input-event', {}, { type: 'keyDown', modifiers: ['isautorepeat'] })
    vi.setSystemTime(10_200)
    ask(guest)

    expect(mocks.openExternal).toHaveBeenCalledTimes(1)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('spends a pending press when opening unattended and accepts a new click', () => {
    allow()
    const guest = mockGuest()
    trackBrowserGuestInputGesture(guest)
    click(guest)

    vi.advanceTimersByTime(1_500)
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(100)
    click(guest, 'mouseUp')
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1_500)
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(10)
    click(guest)
    vi.advanceTimersByTime(10)
    click(guest, 'mouseUp')
    ask(guest, { unattended: false })
    expect(mocks.openExternal).toHaveBeenCalledTimes(2)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('asks when the request is not the top document navigating itself', () => {
    allow()
    // A frame, window.open, an openExternal request or an agent-led tab.
    expect(ask(mockGuest(), { unattended: false })).toBe(true)
    // An embedded frame's origin has the answer, but the tab shows another site.
    expect(ask(mockGuest('https://news.example'))).toBe(true)
    // A sandboxed top document has an opaque origin.
    expect(ask(mockGuest('null'))).toBe(true)

    expect(mocks.openExternal).not.toHaveBeenCalled()
    expect(prompt).toHaveBeenCalledTimes(3)
  })

  it('asks for local files, whose answer every saved page shares', () => {
    allow(BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN)
    const guest = mockGuest('file://', 'file:///tmp/page.html')

    ask(guest)

    expect(mocks.openExternal).not.toHaveBeenCalled()
    expect(prompt).toHaveBeenCalledTimes(1)

    trackBrowserGuestInputGesture(guest)
    click(guest)
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(LINK)
    expect(prompt).toHaveBeenCalledTimes(1)
  })

  it('opens unattended for a remembered loopback HTTP site', () => {
    const origin = 'http://127.0.0.1:3000'
    allow(origin)

    ask(mockGuest(origin, `${origin}/landing`))

    expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(LINK)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('always asks for streamed pages and browser-started redirects', () => {
    allow()
    ask(mockGuest(), { target: 'stream-viewers' })
    ask(mockGuest(), { requestingUrl: () => null, pageInitiated: false })

    expect(mocks.openExternal).not.toHaveBeenCalled()
    expect(prompt).toHaveBeenCalledTimes(2)
  })

  it('asks once when no app handles the link, without repeating the handler lookup', () => {
    allow()
    mocks.appName.mockImplementation(() => '')
    const guest = mockGuest()

    ask(guest)
    prompt.mockClear()
    mocks.appName.mockClear()
    expect(ask(guest)).toBe(true)

    expect(mocks.openExternal).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
    expect(mocks.appName).not.toHaveBeenCalled()
  })

  it('asks when the unasked launch fails, so the user sees why nothing opened', async () => {
    allow()
    mocks.openExternal.mockRejectedValueOnce(new Error('no handler'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    ask(mockGuest())
    await vi.runAllTimersAsync()

    expect(prompt).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('asks with the checkbox until the user answers always, then stops asking', async () => {
    const guest = mockGuest()

    ask(guest)
    expect(mocks.openExternal).not.toHaveBeenCalled()
    const opened = prompt.mock.calls[0][0]
    expect(opened.details()).toMatchObject({ origin: SITE, rememberSite: SITE, scheme: 'chat' })
    await opened.settle('always')
    expect(mocks.openExternal).toHaveBeenCalledTimes(1)

    // The answered prompt was this document's launch; the next visit opens the app unasked.
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledTimes(1)
    noteBrowserStartedLoadCommitted(guest)
    ask(guest)
    expect(mocks.openExternal).toHaveBeenCalledTimes(2)
    expect(prompt).toHaveBeenCalledTimes(1)
  })
})

describe('isStartedByTopDocument', () => {
  it('accepts only the top document as initiator', () => {
    const guest = mockGuest()
    const frame = (frameTreeNodeId: number, destroyed = false): Electron.WebFrameMain =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the two members below are read.
      ({ frameTreeNodeId, isDestroyed: () => destroyed }) as unknown as Electron.WebFrameMain

    expect(isStartedByTopDocument(guest, frame(1))).toBe(true)
    // A subframe, an opener's page, a gone frame and the browser itself.
    expect(isStartedByTopDocument(guest, frame(7))).toBe(false)
    expect(isStartedByTopDocument(guest, frame(1, true))).toBe(false)
    expect(isStartedByTopDocument(guest, null)).toBe(false)
  })
})
