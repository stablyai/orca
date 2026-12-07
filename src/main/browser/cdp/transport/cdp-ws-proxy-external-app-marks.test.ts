import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  browserGuestDrive,
  releaseBrowserGuestDrive
} from '../../guest-lifecycle/prompts/browser-external-app-guest-state'
import { readBrowserExternalAppInitiator } from '../../guest-lifecycle/prompts/browser-external-app-attribution'
import { requestBrowserExternalAppLaunchForGuest } from '../../guest-lifecycle/prompts/browser-external-app-launch'
import { cancelBrowserPagePrompts } from '../../guest-lifecycle/prompts/browser-page-prompts'
import { trackBrowserGuestInputGesture } from '../../guest-lifecycle/input/browser-guest-input-gesture'
import {
  registerBrowserSessionSitePermissions,
  sessionBrowserSitePermissions
} from '../../site-settings/permissions/browser-site-permission-memory'
import { CdpWsProxy } from './cdp-ws-proxy'
import { connect, createMockWebContents, sendAndReceive } from './cdp-ws-proxy-test-harness'

const { openExternal, contentsByFrame } = vi.hoisted(() => ({
  openExternal: vi.fn(async (_url: string) => {}),
  contentsByFrame: new Map<unknown, unknown>()
}))

vi.mock('electron', () => ({
  app: { getApplicationNameForProtocol: () => 'Chat', getPath: () => '/tmp' },
  shell: { openExternal },
  webContents: {
    fromId: vi.fn(),
    fromFrame: (frame: unknown) => contentsByFrame.get(frame)
  }
}))
// The focused field is in the page's own frame.
vi.mock('../input/guest-focused-frame-route', () => ({
  resolveFocusedFrameRoute: async () => ({
    kind: 'widget',
    hasFocusedLocalFrame: true,
    contextId: 7
  })
}))

const SITE = 'https://chat.example.com'
const LINK = 'chat://open?channel=general'
const MARKED = { agentOpened: false, cdpProxy: true }
const PAINT_PROBE = "[performance.getEntriesByType('paint').length > 0, performance.timeOrigin]"

/** The page's mark as an act reached it, and what the page's ask for the app then did. */
type Reached = { mark: unknown; launched: boolean; prompted: boolean }

// The proxy was created outside any paired device's call, as the bridge creates it for the page.
describe('a CDP proxy client’s input marks the page as it lands, after the desktop user’s click', () => {
  let proxy: CdpWsProxy
  let guest: Electron.WebContents & EventEmitter
  let reached: Reached[]
  /** Marks the page still held just after each desktop click: always none. */
  let afterDesktopClicks: unknown[]
  /** The reload's wait for lifecycle events, not the proxy's own start, gets the click. */
  let clickInLifecycleWait: boolean
  /** Marks the page held just after it was freed while handling keys before their edit command. */
  let afterKeysHandled: unknown[]
  const renderer = { send: vi.fn(), isDestroyed: () => false, on: vi.fn(), off: vi.fn() }
  const manager = {
    isAgentLedGuest: () => false,
    isAgentLeadingGuest: () => false,
    isAgentCommandRunningForGuest: () => false,
    resolvePagePromptTarget: () => ({
      browserPageId: 'page-1',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prompts only send to the renderer and check it is alive.
      renderer: renderer as unknown as Electron.WebContents
    })
  }
  const prompts = (): number =>
    renderer.send.mock.calls.filter(([channel]) => channel === 'browser:page-prompt-requested')
      .length

  /** What the input set off: the page's own main frame asks for an always-allowed app. */
  function asksForApp(): void {
    const launches = openExternal.mock.calls.length
    const asked = prompts()
    requestBrowserExternalAppLaunchForGuest(manager, guest, LINK, {
      kind: 'will-navigate',
      isMainFrame: true,
      initiator: readBrowserExternalAppInitiator(guest.mainFrame, guest)
    })
    reached.push({
      mark: browserGuestDrive(guest),
      launched: openExternal.mock.calls.length > launches,
      prompted: prompts() > asked
    })
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    openExternal.mockClear()
    renderer.send.mockClear()
    reached = []
    afterDesktopClicks = []
    clickInLifecycleWait = false
    afterKeysHandled = []
    const { once: _once, ...contents } = createMockWebContents().webContents
    const session = {}
    const memory = sessionBrowserSitePermissions('partition-proxy-marks')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: site permissions are keyed by session identity only.
    registerBrowserSessionSitePermissions(session as unknown as Electron.Session, memory)
    memory.set(SITE, ['external-app:chat'], 'allow')
    const mainFrame = { origin: SITE, parent: null, isDestroyed: () => false }
    const page = Object.assign(new EventEmitter(), contents, {
      id: 800,
      session,
      mainFrame,
      getType: () => 'webview',
      isOffscreen: () => false
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the proxy, marks and launch requests read only the members this page sets.
    guest = page as unknown as Electron.WebContents & EventEmitter
    contentsByFrame.set(mainFrame, guest)
    page.sendInputEvent.mockImplementation(() => asksForApp())
    page.reload.mockImplementation(() => asksForApp())
    // The select-all a key chord runs fires the field's handlers, which send the page to the app.
    Object.assign(page, { selectAll: () => asksForApp() })
    page.debugger.sendCommand.mockImplementation(async (method, params) => {
      if (
        (method === 'Runtime.evaluate' && params?.expression === PAINT_PROBE) ||
        (method === 'Page.enable' && clickInLifecycleWait)
      ) {
        // The desktop user clicks the page while its input waits for the page to paint.
        guest.emit('before-mouse-event', {}, { type: 'mouseDown' })
        afterDesktopClicks.push(browserGuestDrive(guest))
      }
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('MessageChannel')) {
        // The page is freed while it handles the keys, before their edit command runs.
        releaseBrowserGuestDrive(guest)
        afterKeysHandled.push(browserGuestDrive(guest))
      }
      if (method === 'Runtime.evaluate' && params?.contextId === 7) {
        asksForApp()
        return { result: { value: 'inserted' } }
      }
      if (method === 'Input.dispatchMouseEvent' && params?.type === 'mousePressed') {
        asksForApp()
      }
      return {}
    })
    // As the browser manager tracks it. Only Date is faked, and it stands still, so the desktop
    // click is recent when the page asks: the mark made since it must still decide.
    trackBrowserGuestInputGesture(guest)
    proxy = new CdpWsProxy(guest, () => () => {})
  })

  afterEach(async () => {
    // Each input waited for the paint, and the reload for its lifecycle events, where the desktop
    // user's click cleared the mark.
    expect(afterDesktopClicks).toEqual([null])
    await proxy.stop()
    cancelBrowserPagePrompts('page-1')
    guest.emit('destroyed')
    vi.useRealTimers()
  })

  const sendFromClient = async (method: string, params: Record<string, unknown>) => {
    const client = await connect(await proxy.start())
    clickInLifecycleWait = method === 'Page.reload'
    try {
      return await sendAndReceive(client, { id: 1, method, params })
    } finally {
      client.close()
    }
  }

  it('marks a mouse press', async () => {
    await sendFromClient('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: 5,
      y: 5,
      button: 'left',
      clickCount: 1
    })
    expect(reached).toEqual([{ mark: MARKED, launched: false, prompted: true }])
  })

  it('marks a key press delivered to the page’s widget', async () => {
    await sendFromClient('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', text: 'a' })
    expect(reached[0]).toEqual({ mark: MARKED, launched: false, prompted: true })
  })

  it('marks a key chord’s edit command again, after the page handled its keys', async () => {
    const meta = process.platform === 'darwin'
    await sendFromClient('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'a',
      modifiers: meta ? 4 : 2,
      commands: ['selectAll']
    })
    expect(afterKeysHandled[0]).toBeNull()
    // The key press asked first; the select-all, marked again, joined that open question.
    expect(reached.map(({ mark, launched }) => ({ mark, launched }))).toEqual([
      { mark: MARKED, launched: false },
      { mark: MARKED, launched: false }
    ])
  })

  it('marks text the page inserts by script', async () => {
    await sendFromClient('Input.insertText', { text: 'hi' })
    expect(reached).toEqual([{ mark: MARKED, launched: false, prompted: true }])
  })

  it('marks the page as it reloads, past the wait for its lifecycle events', async () => {
    await sendFromClient('Page.reload', {})
    expect(reached).toEqual([{ mark: MARKED, launched: false, prompted: true }])
  })
})
