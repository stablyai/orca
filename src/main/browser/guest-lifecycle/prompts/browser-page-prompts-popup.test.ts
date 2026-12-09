import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserManager } from '../manager/browser-manager'
import {
  registerBrowserRouteGuestPopup,
  resetBrowserRouteGuestPopupOwnership
} from '../../routing/guest-authority/browser-route-guest-popup-ownership'
import { cancelBrowserPagePrompts, openBrowserPagePrompt } from './browser-page-prompts'

const webContentsById = new Map<number, Electron.WebContents>()

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  WebContentsView: class {},
  app: { getPath: () => '/downloads' },
  clipboard: { writeText: vi.fn() },
  shell: { openExternal: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  webContents: { fromId: (id: number) => webContentsById.get(id) ?? null }
}))

type MockContents = Electron.WebContents & {
  sent: { channel: string; payload: Record<string, unknown> }[]
}

function createMockContents(id: number, type: 'webview' | 'window' = 'window'): MockContents {
  const sent: { channel: string; payload: Record<string, unknown> }[] = []
  const emitter = new EventEmitter()
  const debuggerEmitter = new EventEmitter()
  Object.assign(emitter, {
    id,
    sent,
    debugger: debuggerEmitter,
    session: { id: 'session-1' },
    getType: () => type,
    getURL: () => 'https://example.test',
    getTitle: () => 'Example',
    isDestroyed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    setWindowOpenHandler: () => {},
    send: (channel: string, payload: Record<string, unknown>) => {
      sent.push({ channel, payload })
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prompt target resolution and policy attachment only call the WebContents methods mocked above.
  const contents = emitter as unknown as MockContents
  webContentsById.set(id, contents)
  return contents
}

function openPermissionPrompt(
  manager: BrowserManager,
  requester: Electron.WebContents,
  origin: string
): string {
  return openBrowserPagePrompt({
    kind: 'site-permission',
    requester,
    target: manager.resolvePagePromptTarget(requester),
    details: () => ({ origin, permissions: ['notifications'] }),
    parseAnswer: (value) => (value === 'allow' || value === 'block' ? value : undefined),
    settle: () => {}
  })
}

afterEach(() => {
  cancelBrowserPagePrompts('page-opener')
  resetBrowserRouteGuestPopupOwnership()
  webContentsById.clear()
})

describe('standalone popup page prompt routing', () => {
  it('omits opener browserPageId for regular and route popups while keeping tab-close cleanup', () => {
    const manager = new BrowserManager()
    const renderer = createMockContents(900)
    const opener = createMockContents(100, 'webview')
    const popup = createMockContents(200, 'window')
    const routePopup = createMockContents(201, 'window')

    manager.attachGuestPolicies(opener)
    expect(
      manager.registerGuest({
        browserPageId: 'page-opener',
        webContentsId: opener.id,
        rendererWebContentsId: renderer.id
      })
    ).toBe(true)
    manager.attachGuestPolicies(popup, {
      browserTabId: 'page-opener',
      rootGuestWebContentsId: opener.id
    })
    registerBrowserRouteGuestPopup({
      popupWebContentsId: routePopup.id,
      openerWebContentsId: opener.id
    })

    // The opener tab keeps its browserPageId so hidden/unfocused tabs hold its prompt.
    expect(openPermissionPrompt(manager, opener, 'https://opener.test')).toBe('prompting')
    // While the opener tab has a held prompt, standalone popups still prompt without inheriting the tab hold.
    expect(openPermissionPrompt(manager, popup, 'https://popup.test')).toBe('prompting')
    // A second concurrent prompt from the same popup is still refused.
    expect(openPermissionPrompt(manager, popup, 'https://popup-other.test')).toBe('refused')
    expect(openPermissionPrompt(manager, routePopup, 'https://route-popup.test')).toBe('prompting')

    const requested = renderer.sent.filter((msg) => msg.channel === 'browser:page-prompt-requested')
    expect(requested).toHaveLength(3)
    expect(requested[0].payload.browserPageId).toBe('page-opener')
    expect(requested[1].payload.browserPageId).toBeUndefined()
    expect(requested[2].payload.browserPageId).toBeUndefined()

    // Closing the opener tab still cancels prompts opened by its popups.
    cancelBrowserPagePrompts('page-opener')
    const closed = renderer.sent.filter((msg) => msg.channel === 'browser:page-prompt-closed')
    expect(closed).toHaveLength(3)
    manager.unregisterAll()
  })
})
