import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrowserManager } from '../browser-manager'
import {
  noteBrowserStartedLoadCommitted,
  requestBrowserExternalAppLaunch
} from '../../prompts/browser-external-app-launch'
import type * as ExternalAppLaunch from '../../prompts/browser-external-app-launch'
import { initializeBrowserProcessUserAgent } from '../../../identity/browser-process-user-agent'

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  WebContentsView: class {},
  app: { getPath: () => '/downloads', isReady: () => false, userAgentFallback: 'Chrome/140' },
  clipboard: { writeText: vi.fn() },
  shell: { openExternal: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  webContents: { fromId: () => null }
}))

vi.mock('../../prompts/browser-external-app-launch', async (importOriginal) => ({
  ...(await importOriginal<typeof ExternalAppLaunch>()),
  requestBrowserExternalAppLaunch: vi.fn(() => true),
  noteBrowserStartedLoadCommitted: vi.fn()
}))

const TOP_FRAME = {
  frameTreeNodeId: 1,
  url: 'https://chat.example/landing',
  isDestroyed: () => false
}
const SUBFRAME = { frameTreeNodeId: 2, url: 'https://ads.example/slot', isDestroyed: () => false }
const LINK = 'chat://open'

initializeBrowserProcessUserAgent('clean')

let manager: BrowserManager
let guest: Electron.WebContents

function mockGuest(id: number): Electron.WebContents {
  const emitter = new EventEmitter()
  Object.assign(emitter, {
    id,
    debugger: new EventEmitter(),
    mainFrame: TOP_FRAME,
    session: { id: 'session-1' },
    getType: () => 'webview',
    getURL: () => TOP_FRAME.url,
    getTitle: () => '',
    getUserAgent: () => 'Chrome/140',
    setUserAgent: () => {},
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    setWindowOpenHandler: () => {},
    send: () => {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: policy attachment and the navigation handlers only call the WebContents members mocked above.
  return emitter as unknown as Electron.WebContents
}

beforeEach(() => {
  guest = mockGuest(100)
  manager = new BrowserManager()
  manager.attachGuestPolicies(guest)
})

afterEach(() => {
  manager.unregisterAll()
  vi.mocked(requestBrowserExternalAppLaunch).mockClear()
  vi.mocked(noteBrowserStartedLoadCommitted).mockClear()
})

function navigate(
  event: 'will-navigate' | 'will-redirect',
  initiator: typeof TOP_FRAME | null,
  isMainFrame = true,
  requester = guest
): boolean | undefined {
  requester.emit(event, { preventDefault: () => {}, initiator }, LINK, false, isMainFrame)
  return vi.mocked(requestBrowserExternalAppLaunch).mock.lastCall?.[0].unattended
}

it('lets only the top document navigating itself use a saved answer without a click', () => {
  expect(navigate('will-navigate', TOP_FRAME)).toBe(true)
  expect(navigate('will-redirect', TOP_FRAME)).toBe(true)

  // A frame navigating the tab, a frame's own redirect, and a browser-started load.
  expect(navigate('will-navigate', SUBFRAME)).toBe(false)
  expect(navigate('will-redirect', TOP_FRAME, false)).toBe(false)
  expect(navigate('will-navigate', null)).toBe(false)
})

it('asks while an agent leads the tab', () => {
  vi.spyOn(manager, 'isAgentLeadingGuest').mockReturnValue(true)

  expect(navigate('will-navigate', TOP_FRAME)).toBe(false)
})

it.each(['desktop input', 'a browser-started load'])('restricts popups until %s', (release) => {
  const popup = mockGuest(101)
  manager.attachGuestPolicies(popup, { browserTabId: 'opener', rootGuestWebContentsId: guest.id })
  const load = (initiator: typeof TOP_FRAME | null): void => {
    popup.emit('did-start-navigation', { initiator }, TOP_FRAME.url, false, true)
    popup.emit('did-navigate', {}, TOP_FRAME.url)
  }

  load(null)
  expect(navigate('will-navigate', TOP_FRAME, true, popup)).toBe(false)

  load(TOP_FRAME)
  expect(navigate('will-navigate', TOP_FRAME, true, popup)).toBe(false)

  if (release === 'desktop input') {
    popup.emit('before-mouse-event', {}, { type: 'mouseDown' })
  } else {
    load(null)
  }
  expect(navigate('will-navigate', TOP_FRAME, true, popup)).toBe(true)
})

it('restores the unasked launch only when a browser-started load commits', () => {
  const load = (initiator: typeof TOP_FRAME | null): void => {
    guest.emit('did-start-navigation', { initiator }, TOP_FRAME.url, false, true)
    // A same-document navigation meanwhile is not a new load.
    guest.emit('did-start-navigation', { initiator: TOP_FRAME }, TOP_FRAME.url, true, true)
    guest.emit('did-navigate', {}, TOP_FRAME.url)
  }

  load(TOP_FRAME)
  expect(noteBrowserStartedLoadCommitted).not.toHaveBeenCalled()

  load(null)
  expect(noteBrowserStartedLoadCommitted).toHaveBeenCalledExactlyOnceWith(guest)

  // A later commit without a new browser-started load restores nothing.
  guest.emit('did-navigate', {}, TOP_FRAME.url)
  expect(noteBrowserStartedLoadCommitted).toHaveBeenCalledTimes(1)
})

it('keeps the launch spent when Electron reports a renderer navigation with no initiator', () => {
  const event = { preventDefault: () => {}, initiator: null }
  guest.emit('did-start-navigation', event, TOP_FRAME.url, false, true)
  guest.emit('will-navigate', event, TOP_FRAME.url, false, true)
  guest.emit('did-navigate', {}, TOP_FRAME.url)

  expect(noteBrowserStartedLoadCommitted).not.toHaveBeenCalled()
})

it.each(['will-navigate', 'will-redirect'] as const)(
  'blocks uppercase FILE: URLs without requesting an external app launch on %s',
  (eventName) => {
    const preventDefault = vi.fn()
    guest.emit(
      eventName,
      { preventDefault, initiator: TOP_FRAME },
      'FILE:///etc/passwd',
      false,
      true
    )

    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(requestBrowserExternalAppLaunch).not.toHaveBeenCalled()
  }
)
