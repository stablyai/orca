import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { respondToBrowserPagePrompt } from '../../browser/guest-lifecycle/prompts/browser-page-prompts'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'
import { registerExternalAppLinkHandler } from './external-app-link-handler'

const mocks = vi.hoisted(() => ({ openExternal: vi.fn(async (_url: string) => {}) }))

vi.mock('electron', () => ({
  app: { getApplicationNameForProtocol: () => 'Chat' },
  shell: { openExternal: mocks.openExternal },
  ipcMain: { handle: vi.fn() },
  BrowserWindow: {}
}))

const APP_URL = 'http://localhost:5173'
const LINK = 'chat://open?team=1'

type Sent = { channel: string; payload: { requestId: string; details: unknown } }
let nextId = 1

function mockContents(type: 'window' | 'webview', url = `${APP_URL}/index.html`) {
  const sent: Sent[] = []
  const contents = Object.assign(new EventEmitter(), {
    id: nextId++,
    sent,
    isDestroyed: () => false,
    getType: () => type,
    getURL: () => url,
    send: (channel: string, payload: Sent['payload']) => sent.push({ channel, payload })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the trust check and the prompt only use the members mocked above.
  return contents as unknown as Electron.WebContents & { sent: Sent[] }
}

async function clickLink(sender: Electron.WebContents, rawUrl: unknown): Promise<void> {
  let handler: IpcHandleListener | undefined
  registerExternalAppLinkHandler({ handle: (_channel, listener) => (handler = listener) })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only event.sender.
  await handler?.({ sender } as Electron.IpcMainInvokeEvent, rawUrl)
}

beforeEach(() => {
  // The dev fallback of the real trust check: an unregistered window on the renderer origin is the app.
  vi.stubEnv('ELECTRON_RENDERER_URL', APP_URL)
  mocks.openExternal.mockClear()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

it('opens a terminal app link only after the asking app window answers Open', async () => {
  const appWindow = mockContents('window')
  await clickLink(appWindow, LINK)

  expect(appWindow.sent).toHaveLength(1)
  const { requestId, details } = appWindow.sent[0].payload
  expect(details).toMatchObject({
    // Linux skips the name lookup: it returns a .desktop file ID.
    appName: process.platform === 'linux' ? null : 'Chat',
    scheme: 'chat',
    terminalLink: LINK
  })
  expect(mocks.openExternal).not.toHaveBeenCalled()

  const otherWindow = mockContents('window')
  expect(await respondToBrowserPagePrompt(otherWindow, { requestId, answer: true })).toBe(
    'rejected'
  )
  expect(mocks.openExternal).not.toHaveBeenCalled()

  expect(await respondToBrowserPagePrompt(appWindow, { requestId, answer: true })).toBe('answered')
  expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(LINK)
})

it('opens nothing when the user cancels', async () => {
  const appWindow = mockContents('window')
  await clickLink(appWindow, LINK)

  const { requestId } = appWindow.sent[0].payload
  await respondToBrowserPagePrompt(appWindow, { requestId, answer: null })

  expect(mocks.openExternal).not.toHaveBeenCalled()
})

it.each([
  'javascript://%0Aalert(1)',
  'file:///etc/passwd',
  'https://example.com/',
  'chrome://settings',
  'not a url',
  42
])('never asks about or opens %s', async (rawUrl) => {
  const appWindow = mockContents('window')
  await clickLink(appWindow, rawUrl)

  expect(appWindow.sent).toEqual([])
  expect(mocks.openExternal).not.toHaveBeenCalled()
})

it.each([
  ['a web page guest', mockContents('webview')],
  ['a window on another origin', mockContents('window', 'https://evil.example/')]
])('ignores a link sent by %s', async (_name, sender) => {
  await clickLink(sender, LINK)

  expect(sender.sent).toEqual([])
  expect(mocks.openExternal).not.toHaveBeenCalled()
})
