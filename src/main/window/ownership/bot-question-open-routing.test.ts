import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/structured-agent-session-projection'
import type { BotOpenRequest } from '#shared/window-ownership/bot-open-request'
import { workspaceIdentityOf, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import {
  createWindowOwnershipSnapshotReader,
  type WindowOwnershipReader
} from '#shared/window-ownership/window-ownership-snapshot-reader'
import { safelyRevealWindow } from '../activation/focus-existing-window'
import { registerAppWindow } from '../app-window-registry'
import {
  consumePendingBotOpen,
  resetBotOpenRoutingState,
  routeBotOpenInMain
} from './bot-open-routing'
import { openMainWindowIfAvailable } from './workspace-selection'

const owners = vi.hoisted((): { home: string; tab: string; lookup?: WindowOwnershipReader } => ({
  home: 'main',
  tab: 'tab-window'
}))
vi.mock('electron', () => ({ app: {} }))
vi.mock('../app-window-routing', () => ({
  ownerOf: () => owners.home,
  ownerOfTab: (ws: WorkspaceIdentity, tabId: string) =>
    owners.lookup?.groups?.ownerOfTab(ws, tabId) ?? owners.tab
}))
vi.mock('./workspace-selection', () => ({ openMainWindowIfAvailable: vi.fn() }))
vi.mock('../activation/focus-existing-window', () => ({ safelyRevealWindow: vi.fn() }))

const open = (target: BotOpenRequest['target']): BotOpenRequest => ({
  hostId: 'local',
  homeWorkspaceKey: 'folder:home',
  botId: 'bot',
  target
})
const question = open({
  kind: 'chat',
  sessionId: 'chat',
  question: { itemUid: 'item', questionId: 'question' }
})
const opened: BrowserWindow[] = []

/** Leaves the question waiting in a window that has not loaded; resolves once that is settled. */
async function leaveWaiting(): Promise<{ taken: Promise<boolean> }> {
  const taken = routeBotOpenInMain(question)
  await new Promise((resolve) => setImmediate(resolve))
  return { taken }
}

function addWindow(id: number, windowKey: string) {
  const send = vi.fn()
  const webContents = Object.assign(new EventEmitter(), {
    id,
    send,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false
  })
  const fake = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing reads only the registry, liveness and send.
  const window = fake as unknown as BrowserWindow
  registerAppWindow(window, {
    kind: windowKey === 'main' ? 'main' : 'tab',
    restore: 'none',
    windowKey
  })
  opened.push(window)
  return { window, send }
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(owners, { home: 'main', tab: 'tab-window', lookup: undefined })
})
afterEach(() => {
  vi.useRealTimers()
  opened.splice(0).forEach((window) => window.emit('closed'))
  resetBotOpenRoutingState()
})

it('drops a question a loading window still waits for once a newer open goes elsewhere', async () => {
  const main = addWindow(1, 'main')
  const tab = addWindow(2, 'tab-window')
  consumePendingBotOpen(main.window.webContents)
  const { taken } = await leaveWaiting()
  await routeBotOpenInMain(open({ kind: 'web', url: 'https://example.org/', background: true }))
  await routeBotOpenInMain(open({ kind: 'home' }))
  expect(main.send).toHaveBeenLastCalledWith('ownership:botOpen', open({ kind: 'home' }))
  expect(consumePendingBotOpen(tab.window.webContents)).toBeNull()
  expect(await taken).toBe(true)
})

it('keeps a waiting question from an item clicked before it but forwarded after it', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1000 })
  const main = addWindow(1, 'main')
  const tab = addWindow(2, 'tab-window')
  consumePendingBotOpen(main.window.webContents)
  const { taken } = await leaveWaiting()
  const item = { kind: 'item', uid: 'item' } as const
  await routeBotOpenInMain(open({ ...item, forwardedClickAt: 999 }))
  expect(main.send).not.toHaveBeenCalled()
  expect(consumePendingBotOpen(tab.window.webContents)).toEqual(question)
  expect(await taken).toBe(true)

  await routeBotOpenInMain(open({ ...item, forwardedClickAt: 1001 }))
  expect(main.send).toHaveBeenCalledOnce()
})

it('neither raises nor fills a reopened main window for a question a newer open replaced', async () => {
  owners.tab = 'main'
  const reopening = Promise.withResolvers<boolean>()
  vi.mocked(openMainWindowIfAvailable).mockReturnValueOnce(reopening.promise)
  const older = routeBotOpenInMain(question)
  owners.home = 'bot-window'
  const bot = addWindow(3, 'bot-window')
  consumePendingBotOpen(bot.window.webContents)
  await routeBotOpenInMain(open({ kind: 'home' }))
  vi.mocked(safelyRevealWindow).mockClear()
  const main = addWindow(1, 'main')
  reopening.resolve(true)
  await new Promise((resolve) => setImmediate(resolve))
  expect(safelyRevealWindow).not.toHaveBeenCalled()
  expect(consumePendingBotOpen(main.window.webContents)).toBeNull()
  expect(await older).toBe(true)
})

it('tells the asking window when the chat window closes before taking the question', async () => {
  addWindow(1, 'main')
  const tab = addWindow(2, 'tab-window')
  const { taken } = await leaveWaiting()
  tab.window.webContents.emit('destroyed')
  expect(await taken).toBe(false)
})

it('tells the asking window when a background link takes the place of a waiting question', async () => {
  const link = open({ kind: 'web', url: 'https://example.org/', background: true })
  owners.tab = 'main'
  const main = addWindow(1, 'main')
  const { taken } = await leaveWaiting()
  await routeBotOpenInMain(link)
  expect(await taken).toBe(false)
  expect(consumePendingBotOpen(main.window.webContents)).toEqual(link)
})

it('holds an open for the page a reload brings, but not after an aborted navigation', async () => {
  const main = addWindow(1, 'main')
  const contents = main.window.webContents
  owners.tab = 'main'
  consumePendingBotOpen(contents)
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  contents.emit('did-fail-provisional-load', {}, -3, 'ERR_ABORTED', '', true)
  await routeBotOpenInMain(open({ kind: 'home' }))
  expect(main.send).toHaveBeenCalledExactlyOnceWith('ownership:botOpen', open({ kind: 'home' }))

  contents.emit('did-navigate')
  const { taken } = await leaveWaiting()
  expect(main.send).toHaveBeenCalledOnce()
  expect(consumePendingBotOpen(contents)).toEqual(question)
  expect(await taken).toBe(true)
  expect(consumePendingBotOpen(contents)).toBeNull()

  contents.emit('did-fail-provisional-load', {}, -102, 'ERR_CONNECTION_REFUSED', '', true)
  await routeBotOpenInMain(open({ kind: 'home' }))
  expect(main.send).toHaveBeenCalledOnce()
})

it.each([
  { tabIds: ['agent-chat-tab-v1-reopened'], agentSessionIds: ['chat'] },
  { tabIds: [structuredAgentSessionTabId('chat')] }
])('finds the detached window of a chat in tab $tabIds past its bot window', async (tabs) => {
  const home = workspaceIdentityOf('local', 'folder:home')
  owners.home = 'bot-window'
  owners.lookup = createWindowOwnershipSnapshotReader({
    claims: [],
    ownerByWorkspace: { [home]: 'bot-window' },
    splitByWorkspace: { [home]: [{ windowKey: 'tab-window', ...tabs }] }
  })
  const bot = addWindow(3, 'bot-window')
  const tab = addWindow(2, 'tab-window')
  consumePendingBotOpen(bot.window.webContents)
  consumePendingBotOpen(tab.window.webContents)
  expect(await routeBotOpenInMain(question)).toBe(true)
  expect(tab.send).toHaveBeenCalledExactlyOnceWith('ownership:botOpen', question)
  expect(bot.send).not.toHaveBeenCalled()
})
