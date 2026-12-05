import { beforeEach, expect, it, vi } from 'vitest'
import {
  BROWSER_PASSWORD_FILLED_PAGE_CODE,
  markBrowserPasswordAgentFilled,
  resetBrowserPasswordAgentPageGuardsForTests
} from '../../../browser-passwords/browser-password-agent-page-guard'
import { CdpElementCapture } from '../../cdp/commands/cdp-element-capture'
import { AgentBrowserBridge } from '../agent-browser-bridge'
import {
  answerAgentBrowserCommands,
  mockBrowserManager,
  mockWebContents,
  overrideBridgeWebContentsLookup,
  resetAgentBrowserBridgeMocks,
  type ExecFileCallback
} from '../testing/agent-browser-bridge-test-harness'

const mocks = vi.hoisted(() => ({
  exec: vi.fn(),
  fromId: vi.fn(),
  exists: vi.fn(() => false),
  read: vi.fn(() => Buffer.from('')),
  stdin: new Array<string>(),
  proxies: new Array<unknown>()
}))
vi.mock('child_process', () => ({ execFile: mocks.exec }))
vi.mock('fs', () => ({
  existsSync: mocks.exists,
  readFileSync: mocks.read,
  accessSync: vi.fn(),
  chmodSync: vi.fn(),
  constants: { X_OK: 1 }
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/app', getAppPath: () => '/project', isPackaged: false },
  webContents: { fromId: mocks.fromId }
}))
vi.mock('../../cdp/transport/cdp-ws-proxy', () => ({
  CdpWsProxy: class {
    readonly elementCapture = new CdpElementCapture()
    async start() {
      return 'ws://127.0.0.1:9222'
    }
    async stop() {}
    getPort() {
      return 9222
    }
    pointAtNextNode() {}
  }
}))
overrideBridgeWebContentsLookup(AgentBrowserBridge.prototype, mocks.fromId)

beforeEach(() => {
  resetAgentBrowserBridgeMocks({
    webContentsFromIdMock: mocks.fromId,
    existsSyncMock: mocks.exists,
    readFileSyncMock: mocks.read,
    stdinWrites: mocks.stdin,
    cdpWsProxyInstances: mocks.proxies
  })
  mocks.fromId.mockReturnValue(mockWebContents(100, 'https://login.example.test/'))
  resetBrowserPasswordAgentPageGuardsForTests()
})

it('runs work after the commands queued ahead of it on the page, once their state is set', async () => {
  const har: { answer: ExecFileCallback | null } = { answer: null }
  answerAgentBrowserCommands(mocks.exec, mocks.stdin, (command, cb) => {
    if (command.includes('har')) {
      har.answer = cb
      return
    }
    cb(null, JSON.stringify({ success: true, data: {} }), '')
  })
  const bridge = new AgentBrowserBridge(mockBrowserManager())
  const capture = bridge.captureStart(undefined, 'tab-1')
  const sawCapture: boolean[] = []
  const turn = bridge.runInPageTurn(undefined, 'tab-1', async () => {
    sawCapture.push(bridge.holdsPageNetworkState('tab-1'))
    return 'done'
  })
  await vi.waitFor(() => expect(har.answer).not.toBeNull())
  expect(sawCapture).toEqual([])
  har.answer?.(null, JSON.stringify({ success: true, data: {} }), '')
  await capture
  expect(await turn).toBe('done')
  expect(sawCapture).toEqual([true])
})

it('starts no agent-browser session for the work', async () => {
  const bridge = new AgentBrowserBridge(mockBrowserManager())
  expect(await bridge.runInPageTurn(undefined, 'tab-1', async () => 7)).toBe(7)
  expect(mocks.exec).not.toHaveBeenCalled()
})

it('refuses wait --url on a tab a saved password was filled into, before it runs', async () => {
  // The page guard watches the tab for its next document.
  mocks.fromId.mockReturnValue(
    Object.assign(mockWebContents(100, 'https://login.example.test/'), { once: vi.fn() })
  )
  const commands: string[][] = []
  answerAgentBrowserCommands(mocks.exec, mocks.stdin, (command, cb) => {
    commands.push(command)
    cb(null, JSON.stringify({ success: true, data: {} }), '')
  })
  const bridge = new AgentBrowserBridge(mockBrowserManager())
  await bridge.wait({ url: '**/home' }, undefined, 'tab-1')
  expect(commands.some((command) => command[0] === 'wait')).toBe(true)
  commands.length = 0

  markBrowserPasswordAgentFilled(100, 'made-up-test-pass')
  // A page script can copy the filled password into the URL; each glob would test a guess at it.
  await expect(bridge.wait({ url: '**/made-up*' }, undefined, 'tab-1')).rejects.toMatchObject({
    code: BROWSER_PASSWORD_FILLED_PAGE_CODE
  })
  expect(commands.some((command) => command[0] === 'wait')).toBe(false)
})
