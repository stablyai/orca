import { EventEmitter } from 'node:events'
import { vi } from 'vitest'
import type { Mock } from 'vitest'
import { RegisteredBrowserPages } from '../session-routing/registered-browser-pages'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'

export type ExecFileCallback = (error: unknown, stdout?: string, stderr?: string) => void

export type AgentBrowserBridgeMocks = {
  webContentsFromIdMock: Mock
  existsSyncMock: Mock
  readFileSyncMock: Mock
  stdinWrites: string[]
  cdpWsProxyInstances: unknown[]
}

export function mockBrowserManager(
  tabs = new Map<string, number>([['tab-1', 100]]),
  worktrees = new Map<string, string>(),
  overrides: Partial<BrowserManager> = {}
): BrowserManager {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Bridge tests supply only the BrowserManager methods they exercise.
  return {
    getWebContentsIdByTabId: () => tabs,
    getTabIdForWebContentsId: (webContentsId: number) => {
      for (const [tabId, tabWebContentsId] of tabs) {
        if (tabWebContentsId === webContentsId) {
          return tabId
        }
      }
      return null
    },
    getWorktreeIdForTab: (tabId: string) => worktrees.get(tabId),
    getPopupPages: () => [],
    isListedServerPopupPage: () => false,
    hasListedServerPopupPages: () => false,
    closePopupPage: async () => false,
    getGuestWebContentsId: vi.fn(() => null),
    getSessionProfileIdForTab: vi.fn(() => null),
    getBrowserPageLoadError: vi.fn(() => null),
    noteCommandedNavigation: () => {},
    getInFlightNavigationUrl: () => null,
    getBrowserPageCertificateFailure: vi.fn(() => null),
    unregisterGuest: vi.fn(),
    rowState: { getBrowserPageHttpStatus: vi.fn(() => null) },
    paintHolds: { holdPaintForCapture: () => () => {}, holdGuestActive: () => () => {} },
    control: {
      beginAgentCommand: () => ({
        agent: false,
        run: (execute: () => Promise<unknown>) => execute(),
        end: () => {}
      }),
      showAgentPointer: async () => {},
      creditPageInput: () => {},
      runPageCommand: (_pageId: string, _caller: unknown, execute: () => Promise<unknown>) =>
        execute(),
      isAgentUsingPage: () => false,
      handOverAgentActivity: () => {}
    },
    ...overrides
  } as unknown as BrowserManager
}

type MockEmitterListener = (...args: any[]) => void

export type MockWebContentsDebugger = {
  isAttached: Mock<() => boolean>
  attach: Mock<(protocolVersion?: string) => void>
  detach: Mock<() => void>
  sendCommand: Mock<(method: string, commandParams?: unknown) => Promise<unknown>>
  on: Mock<(event: string, listener: MockEmitterListener) => void>
  removeListener: Mock<(event: string, listener: MockEmitterListener) => void>
}

export type MockWebContents = {
  id: number
  getURL: () => string
  getTitle: () => string
  loadURL: Mock<(nextUrl: string) => Promise<void>>
  isLoading: Mock<() => boolean>
  isLoadingMainFrame: Mock<() => boolean>
  isWaitingForResponse: Mock<() => boolean>
  on: Mock<(event: string, listener: MockEmitterListener) => void>
  removeListener: Mock<(event: string, listener: MockEmitterListener) => void>
  isDestroyed: () => boolean
  isCrashed: () => boolean
  invalidate: Mock<() => void>
  focus: Mock<() => void>
  // Offscreen by default; use 'webview' for guest-direct key input.
  getType: Mock<() => string>
  sendInputEvent: Mock<(event: Electron.KeyboardInputEvent) => void>
  setIgnoreMenuShortcuts: Mock<(ignore: boolean) => void>
  session: EventEmitter
  debugger: MockWebContentsDebugger
}

export function mockWebContents(
  id: number,
  url = 'https://example.com',
  title = 'Example'
): MockWebContents {
  let currentUrl = url
  return {
    id,
    getURL: () => currentUrl,
    getTitle: () => title,
    loadURL: vi.fn(async (nextUrl: string) => {
      currentUrl = nextUrl
    }),
    isLoading: vi.fn(() => false),
    isLoadingMainFrame: vi.fn(() => false),
    isWaitingForResponse: vi.fn(() => false),
    on: vi.fn(),
    removeListener: vi.fn(),
    isDestroyed: () => false,
    isCrashed: () => false,
    invalidate: vi.fn(),
    focus: vi.fn(),
    getType: vi.fn(() => 'window'),
    sendInputEvent: vi.fn(),
    setIgnoreMenuShortcuts: vi.fn(),
    session: new EventEmitter(),
    debugger: {
      isAttached: vi.fn(() => true),
      attach: vi.fn(),
      detach: vi.fn(),
      sendCommand: vi.fn(),
      on: vi.fn(),
      removeListener: vi.fn()
    }
  }
}

// Dynamic require('electron') bypasses the module mock; override the page lookup.
export function overrideBridgeWebContentsLookup(webContentsFromIdMock: Mock): void {
  Object.defineProperty(RegisteredBrowserPages.prototype, 'getWebContents', {
    configurable: true,
    enumerable: true,
    writable: true,
    value(id: number) {
      const target: unknown = webContentsFromIdMock(id)
      return target &&
        typeof target === 'object' &&
        'isDestroyed' in target &&
        typeof target.isDestroyed === 'function' &&
        !target.isDestroyed()
        ? target
        : null
    }
  })
}

// Raw-process execution subscribes to the child's exit event.
export function createFakeAgentBrowserChild<T extends object>(fields: T): EventEmitter & T {
  return Object.assign(new EventEmitter(), fields)
}

/** The agent-browser command a spawn ran: batch commands arrive on stdin, raw CLI tokens in argv. */
export function agentBrowserCommandOf(
  args: readonly string[],
  stdin?: string | Uint8Array
): string[] {
  if (stdin !== undefined && args.includes('batch')) {
    const [command]: string[][] = JSON.parse(
      typeof stdin === 'string' ? stdin : Buffer.from(stdin).toString('utf8')
    )
    return command
  }
  let start = 0
  while (args[start]?.startsWith('--')) {
    start += args[start] === '--json' ? 1 : 2
  }
  return args.slice(start).filter((arg) => arg !== '--json')
}

type FakeAgentBrowserChild = EventEmitter & { kill: Mock }

/** Answers each spawn once its command is known, which for batch is when stdin ends. */
export function answerAgentBrowserCommands(
  execFileMock: Mock,
  stdinWrites: string[],
  answer: (
    command: string[],
    cb: ExecFileCallback,
    args: string[],
    child: FakeAgentBrowserChild,
    opts: { env?: NodeJS.ProcessEnv }
  ) => void
): void {
  execFileMock.mockImplementation(
    (_bin: string, args: string[], opts: { env?: NodeJS.ProcessEnv }, cb: ExecFileCallback) => {
      const child = createFakeAgentBrowserChild({
        kill: vi.fn(),
        stdin: {
          on: vi.fn(),
          end: (text?: string) => {
            if (text !== undefined) {
              stdinWrites.push(text)
            } else if (!args.includes('batch')) {
              // Commands outside a batch were answered from argv at spawn.
              return
            }
            answer(agentBrowserCommandOf(args, text), cb, args, child, opts)
          }
        }
      })
      if (!args.includes('batch')) {
        answer(agentBrowserCommandOf(args), cb, args, child, opts)
      }
      return child
    }
  )
}

export function resetAgentBrowserBridgeMocks(mocks: AgentBrowserBridgeMocks): void {
  vi.clearAllMocks()
  mocks.stdinWrites.length = 0
  mocks.cdpWsProxyInstances.length = 0
  mocks.existsSyncMock.mockReturnValue(false)
  mocks.readFileSyncMock.mockReturnValue(Buffer.from(''))
  mocks.webContentsFromIdMock.mockReturnValue(mockWebContents(100))
}
