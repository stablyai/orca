import { EventEmitter } from 'node:events'
import type * as BrowserErrorTypes from '../../browser-error'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import {
  DESKTOP_RPC_CALLER,
  type RpcCallerIdentity
} from '../../../runtime/rpc/callers/rpc-caller-identity'
import { browserGuestDrive } from '../../guest-lifecycle/prompts/browser-external-app-guest-state'
import { readBrowserExternalAppInitiator } from '../../guest-lifecycle/prompts/browser-external-app-attribution'
import { requestBrowserExternalAppLaunchForGuest } from '../../guest-lifecycle/prompts/browser-external-app-launch'
import { cancelBrowserPagePrompts } from '../../guest-lifecycle/prompts/browser-page-prompts'
import {
  answerBrowserJavaScriptDialog,
  installBrowserJavaScriptDialogs
} from '../../guest-lifecycle/prompts/browser-javascript-dialogs'
import { trackBrowserGuestInputGesture } from '../../guest-lifecycle/input/browser-guest-input-gesture'
import {
  registerBrowserSessionSitePermissions,
  sessionBrowserSitePermissions
} from '../../site-settings/permissions/browser-site-permission-memory'
import {
  FILL_ELEMENT_FUNCTION,
  FOCUS_ELEMENT_FUNCTION,
  READ_ELEMENT_VALUE_FUNCTION,
  SELECT_ALL_ELEMENT_FUNCTION
} from '../../cdp/input/browser-element-functions'
import { BrowserError } from '../../browser-error'

const {
  execFileMock,
  webContentsFromIdMock,
  existsSyncMock,
  readFileSyncMock,
  stdinWrites,
  openExternal,
  contentsByFrame
} = vi.hoisted(() => ({
  execFileMock: vi.fn(),
  webContentsFromIdMock: vi.fn(),
  existsSyncMock: vi.fn(() => false),
  readFileSyncMock: vi.fn(() => Buffer.from('')),
  stdinWrites: new Array<string>(),
  openExternal: vi.fn(async (_url: string) => {}),
  contentsByFrame: new Map<unknown, unknown>()
}))
/** Waits a command passes before it acts; a test puts the desktop user's input in one. */
type CommandHooks = Partial<Record<'route' | 'pointer' | 'capture', () => Promise<void> | void>>
const hooks = vi.hoisted(() => {
  const none: CommandHooks = {}
  return none
})
/** The page's pending passkey request, and what its script does once the request is rejected. */
const passkey = vi.hoisted(() => ({ pending: false, onRejected: () => {} }))

vi.mock('child_process', () => ({ execFile: execFileMock }))
vi.mock('fs', () => ({
  existsSync: existsSyncMock,
  readFileSync: readFileSyncMock,
  accessSync: vi.fn(),
  chmodSync: vi.fn(),
  constants: { X_OK: 1 }
}))
vi.mock('os', () => ({ platform: () => 'darwin', arch: () => 'arm64' }))
vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/app'),
    getAppPath: vi.fn(() => '/project'),
    isPackaged: false,
    getApplicationNameForProtocol: () => 'Chat'
  },
  BrowserWindow: { fromWebContents: () => null },
  shell: { openExternal },
  webContents: {
    fromId: webContentsFromIdMock,
    fromFrame: (frame: unknown) => contentsByFrame.get(frame)
  }
}))
const { CdpWsProxyMock } = vi.hoisted(() => {
  const instances: unknown[] = []
  const MockClass = vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.start = vi.fn(async () => 'ws://127.0.0.1:9222')
    this.stop = vi.fn(async () => {})
    this.getPort = vi.fn(() => 9222)
    instances.push(this)
  })
  return { CdpWsProxyMock: Object.assign(MockClass, { instances }) }
})
vi.mock('../../cdp/transport/cdp-ws-proxy', () => ({ CdpWsProxy: CdpWsProxyMock }))
vi.mock('../../browser-error', () => ({
  BrowserError: class BrowserError extends Error {
    code: string
    constructor(code: string, message: string) {
      super(message)
      this.code = code
    }
  }
}))
vi.mock('../../cdp/commands/cdp-bridge', async () => {
  const { BrowserError } = await vi.importMock<typeof BrowserErrorTypes>('../../browser-error')
  return { BrowserError }
})
// The focused field is in the page's own frame; finding it is a wait the desktop user can act in.
vi.mock('../../cdp/input/guest-focused-frame-route', () => ({
  resolveFocusedFrameRoute: async () => {
    await hooks.route?.()
    return { kind: 'widget', hasFocusedLocalFrame: true, contextId: 7 }
  }
}))
vi.mock('../../webauthn/browser-passkey-requests', () => ({
  getBrowserPasskeyRequest: () => (passkey.pending ? { origin: SITE } : undefined),
  cancelBrowserPasskeyRequests: () => {
    const was = passkey.pending
    passkey.pending = false
    if (was) {
      passkey.onRejected()
    }
    return was
  }
}))
vi.mock('../../cdp/input/guest-file-chooser', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withFileChooserBlocked: <T>(_wc: unknown, run: () => Promise<T>): Promise<T> => run()
}))

import { AgentBrowserBridge } from '../agent-browser-bridge'
import {
  answerAgentBrowserCommands,
  mockBrowserManager,
  mockWebContents,
  overrideBridgeWebContentsLookup,
  resetAgentBrowserBridgeMocks
} from '../testing/agent-browser-bridge-test-harness'

overrideBridgeWebContentsLookup(AgentBrowserBridge.prototype, webContentsFromIdMock)

const PAIRED_PERSON: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone-1' }
const MARKED = { agentOpened: false, cdpProxy: true }
const SITE = 'https://chat.example.com'
const LINK = 'chat://open?channel=general'
const PAGE_ID = 'tab-1'

/** The page's mark as an act reached it, and what the page's ask for the app then did. */
type Reached = { mark: unknown; launched: boolean; prompted: boolean }
type Page = EventEmitter &
  Omit<ReturnType<typeof mockWebContents>, 'on' | 'removeListener' | 'getType'> & {
    getType: () => string
  }

let nextGuestId = 700
const EDIT_FUNCTIONS = new Map([
  [FOCUS_ELEMENT_FUNCTION, 'focus'],
  [FILL_ELEMENT_FUNCTION, 'fill'],
  [SELECT_ALL_ELEMENT_FUNCTION, 'select all']
])

describe('a paired device’s act marks the page as it lands, after the desktop user’s input', () => {
  let bridge: AgentBrowserBridge
  let page: Page
  let reached: Reached[]
  let marksAtRead: unknown[]
  /** Each field edit, with the page's mark as it ran. */
  let edits: [string, unknown][]
  const renderer = { send: vi.fn(), isDestroyed: () => false, on: vi.fn(), off: vi.fn() }
  const manager = {
    isAgentLedGuest: () => false,
    isAgentLeadingGuest: () => false,
    isAgentCommandRunningForGuest: () => false,
    resolvePagePromptTarget: () => ({
      browserPageId: PAGE_ID,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prompts only send to the renderer and check it is alive.
      renderer: renderer as unknown as Electron.WebContents
    })
  }
  const prompts = (): number =>
    renderer.send.mock.calls.filter(([channel]) => channel === 'browser:page-prompt-requested')
      .length
  const guest = (): Electron.WebContents => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: marks, dialogs and launch requests read only the members the page sets.
    return page as unknown as Electron.WebContents
  }

  /** What the act set off: the page's own main frame asks for an always-allowed app. */
  function asksForApp(): void {
    const launches = openExternal.mock.calls.length
    const asked = prompts()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only origin, parent and identity.
    const frame = (page as unknown as { mainFrame: Electron.WebFrameMain }).mainFrame
    requestBrowserExternalAppLaunchForGuest(manager, guest(), LINK, {
      kind: 'will-navigate',
      isMainFrame: true,
      initiator: readBrowserExternalAppInitiator(frame, guest())
    })
    reached.push({
      mark: browserGuestDrive(guest()),
      launched: openExternal.mock.calls.length > launches,
      prompted: prompts() > asked
    })
  }

  /** The desktop user clicks the page, as Electron reports it, which frees it of its drivers. */
  const desktopClick = (): void => {
    page.emit('before-mouse-event', {}, { type: 'mouseDown' })
    expect(browserGuestDrive(guest())).toBeNull()
  }
  /** Runs once: the desktop user's input in the first such wait of the command. */
  const once = (act: () => void): (() => void) => {
    let done = false
    return () => {
      if (!done) {
        done = true
        act()
      }
    }
  }

  function makePage(type: 'webview' | 'window'): Page {
    const { on: _on, removeListener: _off, ...base } = mockWebContents(nextGuestId++, `${SITE}/a`)
    const session = {}
    const memory = sessionBrowserSitePermissions(`partition-${base.id}`)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: site permissions are keyed by session identity only.
    registerBrowserSessionSitePermissions(session as unknown as Electron.Session, memory)
    memory.set(SITE, ['external-app:chat'], 'allow')
    const mainFrame = { origin: SITE, parent: null, isDestroyed: () => false }
    const created = Object.assign(new EventEmitter(), base, {
      session,
      mainFrame,
      getType: () => type,
      isOffscreen: () => false,
      // The spelling fix fires the field's input handler, which sends the page to the app.
      replaceMisspelling: () => asksForApp()
    })
    created.sendInputEvent.mockImplementation(() => asksForApp())
    created.debugger.sendCommand.mockImplementation(
      async (method: string, params?: unknown): Promise<unknown> => {
        const p: Record<string, unknown> =
          params !== null && typeof params === 'object'
            ? Object.fromEntries(Object.entries(params))
            : {}
        if (method === 'Runtime.evaluate' && p.userGesture === true) {
          asksForApp()
          return { result: { value: { x: 5, y: 5, adjusted: true, handled: true } } }
        }
        if (method === 'Runtime.evaluate' && p.contextId === 7) {
          asksForApp()
          return { result: { value: 'inserted' } }
        }
        if (method === 'Runtime.callFunctionOn') {
          const edit = EDIT_FUNCTIONS.get(String(p.functionDeclaration))
          if (edit) {
            edits.push([edit, browserGuestDrive(guest())])
          }
          if (p.functionDeclaration === READ_ELEMENT_VALUE_FUNCTION) {
            marksAtRead.push(browserGuestDrive(guest()))
          } else if (p.functionDeclaration === FILL_ELEMENT_FUNCTION) {
            // The field's input handler sends the page to the app.
            asksForApp()
          }
          return { result: { value: null } }
        }
        if (method === 'Input.dispatchMouseEvent' && p.type === 'mousePressed') {
          asksForApp()
        }
        return {}
      }
    )
    contentsByFrame.set(mainFrame, created)
    // As the browser manager tracks the page's input. Only Date is faked, and it stands still, so
    // every desktop click is recent when the page asks: the mark made since it must still decide.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: gesture tracking reads id, session and input events.
    trackBrowserGuestInputGesture(created as unknown as Electron.WebContents)
    return created
  }

  function usePage(type: 'webview' | 'window'): void {
    page = makePage(type)
    const tabs = new Map([[PAGE_ID, page.id]])
    webContentsFromIdMock.mockImplementation((id: number) => (id === page.id ? page : null))
    bridge = new AgentBrowserBridge(
      mockBrowserManager(tabs, undefined, {
        showAgentPointer: async () => hooks.pointer?.(),
        guardUserFocusForAgentInput: async () => () => {}
      })
    )
    // The element the helper resolves, with the wait for it the desktop user can act in.
    Object.defineProperty(bridge, 'captureElement', {
      value: async () => {
        await hooks.capture?.()
        return { wc: page, captured: { objectId: 'field', sessionId: undefined } }
      }
    })
  }

  const paired = <T>(act: () => Promise<T>): Promise<T> =>
    runWithActiveRpcCaller(PAIRED_PERSON, act)

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    resetAgentBrowserBridgeMocks({
      webContentsFromIdMock,
      existsSyncMock,
      readFileSyncMock,
      stdinWrites,
      cdpWsProxyInstances: CdpWsProxyMock.instances
    })
    answerAgentBrowserCommands(execFileMock, stdinWrites, (_command, cb) =>
      cb(null, JSON.stringify({ success: true, data: {} }), '')
    )
    openExternal.mockClear()
    renderer.send.mockClear()
    reached = []
    marksAtRead = []
    edits = []
    passkey.pending = false
    delete hooks.route
    delete hooks.pointer
    delete hooks.capture
  })

  afterEach(() => {
    cancelBrowserPagePrompts(PAGE_ID)
    page.emit('destroyed')
    vi.useRealTimers()
  })

  it('marks a phone tap’s gesture script after the desktop click during its pointer wait', async () => {
    usePage('window')
    hooks.pointer = once(desktopClick)
    await paired(() => bridge.mouseClick(5, 5, 'left', undefined, PAGE_ID, 12))
    expect(reached).toEqual([{ mark: MARKED, launched: false, prompted: true }])
  })

  it('marks a CDP click as it is sent after the desktop click during its pointer wait', async () => {
    usePage('window')
    hooks.pointer = once(desktopClick)
    await paired(() => bridge.mouseClick(5, 5, 'left', undefined, PAGE_ID))
    expect(reached).toEqual([{ mark: MARKED, launched: false, prompted: true }])
  })

  it('marks a fill as it edits the field, but leaves a value read unmarked', async () => {
    usePage('webview')
    hooks.capture = desktopClick
    await paired(() => bridge.fill('#field', 'hello', undefined, PAGE_ID))
    expect(reached).toEqual([{ mark: MARKED, launched: false, prompted: true }])
    await paired(() => bridge.get('value', '#field', undefined, PAGE_ID))
    expect(marksAtRead).toEqual([null])
  })

  it('marks text inserted by script after the desktop click while its field is found', async () => {
    usePage('webview')
    hooks.route = once(desktopClick)
    await paired(() => bridge.keyboardInsertText('hi', undefined, PAGE_ID))
    expect(reached).toEqual([{ mark: MARKED, launched: false, prompted: true }])
  })

  it('marks a key press as it lands after the desktop click while its field is found', async () => {
    usePage('webview')
    hooks.route = once(desktopClick)
    await paired(() => bridge.keypress('a', undefined, PAGE_ID))
    expect(reached[0]).toEqual({ mark: MARKED, launched: false, prompted: true })
  })

  it('marks the page as a paired device answers its dialog, even while a command waits', async () => {
    usePage('webview')
    installBrowserJavaScriptDialogs(guest(), () => null)
    // A desktop command is running, so the page's queue is busy until it ends.
    let release = (): void => {}
    let started = (): void => {}
    const runningNow = new Promise<void>((resolve) => (started = resolve))
    hooks.route = () => {
      started()
      return new Promise<void>((resolve) => (release = resolve))
    }
    const running = runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () =>
      bridge.keypress('a', undefined, PAGE_ID)
    ).catch(() => {})
    await runningNow
    expect(browserGuestDrive(guest())).toBeNull()
    // `if (confirm('Open the app?')) location.href = 'chat://…'`
    page.emit(
      '-run-dialog',
      { dialogType: 'confirm', messageText: 'Open the app?', defaultPromptText: '' },
      (accepted: boolean) => accepted && asksForApp()
    )
    await expect(paired(() => bridge.dialogAccept(undefined, undefined, PAGE_ID))).resolves.toEqual(
      { accepted: true }
    )
    expect(reached).toEqual([{ mark: MARKED, launched: false, prompted: true }])
    release()
    await running
  })

  it('leaves the page unmarked when the desktop user answers its dialog', () => {
    usePage('webview')
    installBrowserJavaScriptDialogs(guest(), () => null)
    page.emit(
      '-run-dialog',
      { dialogType: 'confirm', messageText: 'Open the app?', defaultPromptText: '' },
      (accepted: boolean) => accepted && asksForApp()
    )
    expect(answerBrowserJavaScriptDialog(page.id, { accept: true, promptText: '' })).toBe(true)
    expect(reached).toEqual([{ mark: null, launched: true, prompted: false }])
  })

  it('marks a focus, clear and select-all as each changes the field, after the desktop click', async () => {
    usePage('webview')
    hooks.capture = desktopClick
    await paired(() => bridge.focus('#field', undefined, PAGE_ID))
    await paired(() => bridge.clear('#field', undefined, PAGE_ID))
    await paired(() => bridge.selectAll('#field', undefined, PAGE_ID))
    expect(edits).toEqual([
      ['focus', MARKED],
      ['fill', MARKED],
      ['select all', MARKED]
    ])
  })

  it('marks the page as a paired device cancels its passkey request, but not the desktop', async () => {
    usePage('webview')
    // `await navigator.credentials.get(…).catch(() => location.href = 'chat://…')`
    passkey.onRejected = asksForApp
    passkey.pending = true
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () => bridge.dialogDismiss(undefined, PAGE_ID))
    passkey.pending = true
    await expect(paired(() => bridge.dialogDismiss(undefined, PAGE_ID))).resolves.toEqual({
      accepted: false
    })
    expect(reached.map(({ mark }) => mark)).toEqual([null, MARKED])
    expect(reached[0].launched).toBe(true)
    expect(reached[1].launched).toBe(false)
  })

  it('marks the page as a paired device fixes a misspelling, but not the desktop', async () => {
    usePage('webview')
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, async () =>
      bridge.replaceMisspelling('hello', undefined, PAGE_ID)
    )
    await paired(async () => bridge.replaceMisspelling('hello', undefined, PAGE_ID))
    expect(reached.map(({ mark }) => mark)).toEqual([null, MARKED])
    expect(reached[0].launched).toBe(true)
    expect(reached[1].launched).toBe(false)
  })

  it('aborts a phone tap without a fallback click when access to the page is lost', async () => {
    usePage('window')
    const deliver = page.debugger.sendCommand.getMockImplementation()
    page.debugger.sendCommand.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'Runtime.evaluate') {
        throw new BrowserError('browser_cdp_error', 'The page’s access was revoked.')
      }
      return deliver?.(method, params)
    })
    await expect(
      paired(() => bridge.mouseClick(5, 5, 'left', undefined, PAGE_ID, 12))
    ).rejects.toThrow('revoked')
    const sent = page.debugger.sendCommand.mock.calls.map(([method]) => method)
    expect(sent).not.toContain('Input.dispatchMouseEvent')
    expect(reached).toEqual([])
  })
})
