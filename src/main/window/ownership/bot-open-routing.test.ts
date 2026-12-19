import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { safelyRevealWindow } from '../activation/focus-existing-window'
import { registerAppWindow } from '../app-window-registry'
import { ownerOf } from '../app-window-routing'
import { setSelectWorkspaceMainWindowOpener } from './workspace-selection'
import {
  consumePendingBotOpen,
  resetBotOpenRoutingState,
  routeBotOpenInMain
} from './bot-open-routing'

vi.mock('electron', () => ({ app: {} }))
vi.mock('../app-window-routing', () => ({ ownerOf: vi.fn(() => 'main') }))
vi.mock('../activation/focus-existing-window', () => ({ safelyRevealWindow: vi.fn() }))
const request = {
  hostId: 'local',
  homeWorkspaceKey: 'folder:home',
  botId: 'bot',
  target: { kind: 'web', url: 'https://example.org/', background: true }
} as const

let owner: BrowserWindow

function makeWindow(id: number): BrowserWindow {
  const webContents = Object.assign(new EventEmitter(), {
    id,
    send: () => {},
    isDestroyed: () => false,
    isLoadingMainFrame: () => false
  })
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only registry events and window liveness are needed for background routing.
  return window as unknown as BrowserWindow
}

beforeEach(() => {
  owner = makeWindow(1)
  registerAppWindow(owner, { kind: 'main', restore: 'none' })
})

afterEach(() => {
  vi.useRealTimers()
  setSelectWorkspaceMainWindowOpener(null)
  owner.emit('closed')
  resetBotOpenRoutingState()
})

it.each([true, false])(
  'reopens main with the requested background mode (%s) and buffers the URL',
  async (background) => {
    owner.emit('closed')
    let revealInBackground: boolean | undefined
    setSelectWorkspaceMainWindowOpener({
      canOpen: () => true,
      open: (options) => {
        revealInBackground = options?.revealInBackground
        owner = makeWindow(2)
        registerAppWindow(owner, { kind: 'main', restore: 'none' })
        return owner
      }
    })
    const link = { ...request, target: { ...request.target, background } }
    expect(await routeBotOpenInMain(link)).toBe(true)
    expect(revealInBackground).toBe(background ? true : undefined)
    expect(consumePendingBotOpen(owner.webContents)).toEqual(link)
  }
)

const other = { ...request, target: { ...request.target, url: 'https://example.org/other' } }

it.each([false, true])(
  'protects an unread URL when the next delivery is live (%s)',
  async (live) => {
    if (live) {
      consumePendingBotOpen(owner.webContents)
      owner.webContents.isLoadingMainFrame = () => true
    }
    expect(await routeBotOpenInMain(request)).toBe(true)
    owner.webContents.isLoadingMainFrame = () => false
    expect(await routeBotOpenInMain(structuredClone(request))).toBe(true)
    expect(await routeBotOpenInMain(other)).toBe(false)
    expect(consumePendingBotOpen(owner.webContents)).toEqual(request)
    expect(consumePendingBotOpen(owner.webContents)).toBeNull()
    expect(await routeBotOpenInMain(other)).toBe(true)
  }
)

it.each([false, true])(
  'preserves focus intent and the original deadline on retry (background: %s)',
  async (background) => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const link = { ...request, target: { ...request.target, background } }
    await routeBotOpenInMain(link)
    vi.mocked(safelyRevealWindow).mockClear()
    vi.setSystemTime(30_000)
    expect(await routeBotOpenInMain(structuredClone(link))).toBe(true)
    expect(safelyRevealWindow).toHaveBeenCalledTimes(background ? 0 : 1)
    expect(await routeBotOpenInMain(other)).toBe(false)
    vi.setSystemTime(30_001)
    expect(await routeBotOpenInMain(other)).toBe(true)
    expect(consumePendingBotOpen(owner.webContents)).toEqual(other)
  }
)

it('keeps independent pending URLs for different owners', async () => {
  const secondary = makeWindow(2)
  registerAppWindow(secondary, { kind: 'workspace', windowKey: 'second', restore: 'none' })
  try {
    await routeBotOpenInMain(request)
    vi.mocked(ownerOf).mockReturnValueOnce('second')
    const second = { ...other, homeWorkspaceKey: 'folder:second' }
    expect(await routeBotOpenInMain(second)).toBe(true)
    expect(consumePendingBotOpen(secondary.webContents)).toEqual(second)
    expect(consumePendingBotOpen(owner.webContents)).toEqual(request)
  } finally {
    secondary.emit('closed')
  }
})

it('rejects a bot URL while the registered owner renderer is crashed', async () => {
  owner.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  expect(await routeBotOpenInMain(request)).toBe(false)
  expect(consumePendingBotOpen(owner.webContents)).toBeNull()
})

it('buffers a bot URL while a previously ready owner reloads after a crash', async () => {
  consumePendingBotOpen(owner.webContents)
  owner.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  owner.webContents.isLoadingMainFrame = () => true
  expect(await routeBotOpenInMain(request)).toBe(true)
  owner.webContents.emit('did-finish-load')
  expect(consumePendingBotOpen(owner.webContents)).toEqual(request)
})

it('discards a buffered URL when the owner is destroyed before its first consume', async () => {
  expect(await routeBotOpenInMain(request)).toBe(true)
  owner.webContents.emit('destroyed')
  expect(consumePendingBotOpen(owner.webContents)).toBeNull()
})
