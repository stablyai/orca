import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotOpenRequest } from '#shared/window-ownership/bot-open-request'
import { safelyRevealWindow } from '../activation/focus-existing-window'
import { registerAppWindow } from '../app-window-registry'
import {
  consumePendingBotOpen,
  resetBotOpenRoutingState,
  routeBotOpenInMain
} from './bot-open-routing'
import { openMainWindowIfAvailable } from './workspace-selection'

const owners = vi.hoisted(() => ({ home: 'main', tab: 'tab-window' }))
vi.mock('electron', () => ({ app: {} }))
vi.mock('../app-window-routing', () => ({
  ownerOf: () => owners.home,
  ownerOfTab: () => owners.tab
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
  Object.assign(owners, { home: 'main', tab: 'tab-window' })
})
afterEach(() => {
  vi.useRealTimers()
  opened.splice(0).forEach((window) => window.emit('closed'))
  resetBotOpenRoutingState()
})

it('raises the popped-out chat window and hands it the question once', async () => {
  const main = addWindow(1, 'main')
  const tab = addWindow(2, 'tab-window')
  consumePendingBotOpen(main.window.webContents)
  consumePendingBotOpen(tab.window.webContents)
  expect(await routeBotOpenInMain(question)).toBe(true)
  expect(tab.send).toHaveBeenCalledExactlyOnceWith('ownership:botOpen', question)
  expect(safelyRevealWindow).toHaveBeenCalledExactlyOnceWith(tab.window)
  expect(main.send).not.toHaveBeenCalled()
})

it('reports a closed chat window instead of sending the question to the home window', async () => {
  const main = addWindow(1, 'main')
  consumePendingBotOpen(main.window.webContents)
  expect(await routeBotOpenInMain(question)).toBe(false)
  expect(main.send).not.toHaveBeenCalled()
  expect(safelyRevealWindow).not.toHaveBeenCalled()
})

it('drops a question a loading window still waits for once a newer open goes elsewhere', async () => {
  const main = addWindow(1, 'main')
  const tab = addWindow(2, 'tab-window')
  consumePendingBotOpen(main.window.webContents)
  const { taken } = await leaveWaiting()
  await routeBotOpenInMain(open({ kind: 'web', url: 'https://example.org/', background: true }))
  await routeBotOpenInMain(open({ kind: 'home' }))
  expect(main.send).toHaveBeenLastCalledWith('ownership:botOpen', open({ kind: 'home' }))
  expect(await taken).toBe(true)
  expect(consumePendingBotOpen(tab.window.webContents)).toBeNull()
})

it('keeps a waiting question through a background link', async () => {
  addWindow(1, 'main')
  const tab = addWindow(2, 'tab-window')
  const { taken } = await leaveWaiting()
  await routeBotOpenInMain(open({ kind: 'web', url: 'https://example.org/', background: true }))
  expect(consumePendingBotOpen(tab.window.webContents)).toEqual(question)
  expect(await taken).toBe(true)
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
  expect(await older).toBe(true)
  expect(safelyRevealWindow).not.toHaveBeenCalled()
  expect(consumePendingBotOpen(main.window.webContents)).toBeNull()
})

it('tells a window that loaded too late its question expired', async () => {
  const tab = addWindow(2, 'tab-window')
  vi.useFakeTimers({ toFake: ['Date'] })
  await leaveWaiting()
  vi.setSystemTime(Date.now() + 30_001)
  expect(consumePendingBotOpen(tab.window.webContents)).toMatchObject({
    target: { question: { itemUid: 'item', questionId: 'question', expired: true } }
  })
})

it('tells the asking window when the chat window closes before taking the question', async () => {
  addWindow(1, 'main')
  const tab = addWindow(2, 'tab-window')
  const { taken } = await leaveWaiting()
  tab.window.webContents.emit('destroyed')
  expect(await taken).toBe(false)
})
