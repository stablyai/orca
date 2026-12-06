import type * as BrowserErrorTypes from '../../browser-error'
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import {
  DESKTOP_RPC_CALLER,
  type RpcCallerIdentity
} from '../../../runtime/rpc/callers/rpc-caller-identity'
import { browserGuestDrive } from '../../guest-lifecycle/prompts/browser-external-app-guest-state'

const { execFileMock, webContentsFromIdMock, existsSyncMock, readFileSyncMock, stdinWrites } =
  vi.hoisted(() => ({
    execFileMock: vi.fn(),
    webContentsFromIdMock: vi.fn(),
    existsSyncMock: vi.fn(() => false),
    readFileSyncMock: vi.fn(() => Buffer.from('')),
    stdinWrites: new Array<string>()
  }))

vi.mock('child_process', () => ({ execFile: execFileMock }))
vi.mock('fs', () => ({
  existsSync: existsSyncMock,
  readFileSync: readFileSyncMock,
  accessSync: vi.fn(),
  chmodSync: vi.fn(),
  constants: { X_OK: 1 }
}))
vi.mock('os', () => ({ platform: () => 'darwin', arch: () => 'arm64' }))
vi.mock('electron', () => {
  return {
    app: { getPath: vi.fn(() => '/app'), getAppPath: vi.fn(() => '/project'), isPackaged: false },
    webContents: { fromId: webContentsFromIdMock }
  }
})
const { CdpWsProxyMock } = vi.hoisted(() => {
  const instances: unknown[] = []
  const MockClass = vi.fn().mockImplementation(function (
    this: Record<string, unknown>,
    _wc: unknown
  ) {
    this._wc = _wc
    this.start = vi.fn(async () => 'ws://127.0.0.1:9222')
    this.stop = vi.fn(async () => {})
    this.getPort = vi.fn(() => 9222)
    instances.push(this)
  })
  return { CdpWsProxyMock: Object.assign(MockClass, { instances }) }
})

vi.mock('../../cdp/transport/cdp-ws-proxy', () => ({
  CdpWsProxy: CdpWsProxyMock
}))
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

import { AgentBrowserBridge } from '../agent-browser-bridge'

import {
  type MockWebContents,
  mockBrowserManager,
  mockWebContents,
  overrideBridgeWebContentsLookup,
  resetAgentBrowserBridgeMocks
} from '../testing/agent-browser-bridge-test-harness'

overrideBridgeWebContentsLookup(AgentBrowserBridge.prototype, webContentsFromIdMock)

// A person on a paired device: its pairing claims no agent, so no agent lead marks the page, and
// its navigation reaches the page without the CDP proxy, which marks what it drives.
const PAIRED_PERSON: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone-1' }

const MARKED = { agentOpened: false, cdpProxy: true }

let nextGuestId = 500

function driveOf(page: MockWebContents): unknown {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drive mark reads only the page's id.
  return browserGuestDrive(page as unknown as Electron.WebContents)
}

describe('a paired device’s person navigating a tab this desktop shows', () => {
  let bridge: AgentBrowserBridge
  /** The page's drive mark at the moment the navigation reached it. */
  let markWhenNavigated: unknown
  /** Ends the page: its mark is module state the next test file in this worker shares. */
  let destroyPage = (): void => {}

  beforeEach(() => {
    resetAgentBrowserBridgeMocks({
      webContentsFromIdMock,
      existsSyncMock,
      readFileSyncMock,
      stdinWrites,
      cdpWsProxyInstances: CdpWsProxyMock.instances
    })
    markWhenNavigated = 'never navigated'
    const base = mockWebContents(nextGuestId++, 'https://chat.example.com/a')
    const loadURL = base.loadURL.getMockImplementation()
    const finished: (() => void)[] = []
    const destroyed: (() => void)[] = []
    destroyPage = () => destroyed.splice(0).forEach((listener) => listener())
    const page = Object.assign(base, {
      once: vi.fn((event: string, listener: () => void) => {
        if (event === 'did-finish-load') {
          finished.push(listener)
        } else if (event === 'destroyed') {
          destroyed.push(listener)
        }
      }),
      navigationHistory: {
        canGoBack: () => true,
        canGoForward: () => false,
        goBack: () => {
          markWhenNavigated = driveOf(page)
          for (const done of finished.splice(0)) {
            done()
          }
        }
      }
    })
    page.loadURL.mockImplementation(async (url: string) => {
      markWhenNavigated = driveOf(page)
      await loadURL?.(url)
    })
    webContentsFromIdMock.mockReturnValue(page)
    bridge = new AgentBrowserBridge(mockBrowserManager(new Map([['tab-1', page.id]])))
  })

  afterEach(() => destroyPage())

  it('marks the page before goto loads anything, so what it loads cannot open an app unasked', async () => {
    await runWithActiveRpcCaller(PAIRED_PERSON, () =>
      bridge.goto('https://chat.example.com/b', undefined, 'tab-1', { reportEffects: false })
    )
    expect(markWhenNavigated).toEqual(MARKED)
  })

  it('marks the page before it goes back in its history', async () => {
    await runWithActiveRpcCaller(PAIRED_PERSON, () => bridge.back(undefined, 'tab-1'))
    expect(markWhenNavigated).toEqual(MARKED)
  })

  it('leaves the desktop’s own navigation unmarked', async () => {
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () =>
      bridge.goto('https://chat.example.com/b', undefined, 'tab-1', { reportEffects: false })
    )
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () => bridge.back(undefined, 'tab-1'))
    expect(markWhenNavigated).toBeNull()
  })
})
