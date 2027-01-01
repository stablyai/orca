import { EventEmitter } from 'node:events'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

import { BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN } from '#shared/browser/site-settings/browser-site-permission'
import type { BrowserSitePermissionMemory } from '../../site-settings/permissions/browser-site-permission-memory'
import { trackBrowserGuestInputGesture } from '../input/browser-guest-input-gesture'
import { isStartedByTopDocument } from '../manager/navigation/browser-main-frame-navigation'
import {
  requestBrowserExternalAppLaunch,
  toBrowserExternalAppUrl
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
})

describe('toBrowserExternalAppUrl', () => {
  it.each([
    'smb://evil.example/share',
    'cifs://evil.example/share',
    'nfs://evil.example/share',
    'search-ms:query=test&crumb=location:\\\\evil.example\\share',
    'ms-msdt:/id%20PCWDiagnostic',
    'ms-appinstaller:?source=https://evil.example/app.appinstaller',
    'ms-officecmd:%7B%7D',
    'jnlp://evil.example/app.jnlp'
  ])('refuses %s, which runs code or leaks NTLM credentials on Windows', (url) => {
    expect(toBrowserExternalAppUrl(url)).toBeNull()
  })

  it.each([
    'orca://open?workspace=1',
    'ms-word:ofe|u|https://corp.example/a.docx',
    'ssh://host.example',
    'vnc://host.example',
    'sftp://host.example/a',
    'slack://open?team=T1'
  ])('still offers %s', (url) => {
    expect(toBrowserExternalAppUrl(url)).not.toBeNull()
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
