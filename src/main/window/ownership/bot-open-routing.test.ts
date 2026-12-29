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
vi.mock('../app-window-routing', () => ({
  ownerOf: vi.fn(() => 'main'),
  ownerOfTab: () => 'popout'
}))
vi.mock('../activation/focus-existing-window', () => ({ safelyRevealWindow: vi.fn() }))
const request = {
  hostId: 'local',
  homeWorkspaceKey: 'folder:home',
  botId: 'bot',
  target: { kind: 'web', url: 'https://example.org/', background: true }
} as const

let owner: BrowserWindow
const delivered: unknown[] = []

function makeWindow(id: number): BrowserWindow {
  const webContents = Object.assign(new EventEmitter(), {
    id,
    send: (_channel: string, payload: unknown) => delivered.push(payload),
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
  delivered.length = 0
  vi.useRealTimers()
  setSelectWorkspaceMainWindowOpener(null)
  owner.emit('closed')
  resetBotOpenRoutingState()
})

it.each([true, false])(
  'reopens main with the requested background mode (%s) and buffers the URL',
  async (background) => {
    owner.emit('closed')
    let inBackground: boolean | undefined
    setSelectWorkspaceMainWindowOpener({
      canOpen: () => true,
      open: (options) => {
        inBackground = options?.inBackground
        owner = makeWindow(2)
        registerAppWindow(owner, { kind: 'main', restore: 'none' })
        return owner
      }
    })
    const link = { ...request, target: { ...request.target, background } }
    expect(await routeBotOpenInMain(link)).toBe(true)
    expect(Boolean(inBackground)).toBe(background)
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
    if (live) {
      owner.webContents.isLoadingMainFrame = () => false
      expect(await routeBotOpenInMain(structuredClone(request))).toBe(true)
    }
    expect(await routeBotOpenInMain(other)).toBe(false)
    expect(delivered).toEqual([])
    expect(consumePendingBotOpen(owner.webContents)).toEqual(request)
    expect(consumePendingBotOpen(owner.webContents)).toBeNull()
    expect(await routeBotOpenInMain(other)).toBe(true)
    expect(delivered).toEqual([other])
  }
)

it.each([false, true])('preserves retry focus intent (background: %s)', async (background) => {
  const link = { ...request, target: { ...request.target, background } }
  await routeBotOpenInMain(link)
  const reveal = vi.mocked(safelyRevealWindow).mockClear()
  expect(await routeBotOpenInMain(structuredClone(link))).toBe(true)
  expect(reveal.mock.calls.some(([window]) => window === owner)).toBe(!background)
})

it('keeps the original inclusive deadline on retry', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  await routeBotOpenInMain(request)
  vi.setSystemTime(30_000)
  expect(await routeBotOpenInMain(request)).toBe(true)
  expect(await routeBotOpenInMain(other)).toBe(false)
  vi.setSystemTime(30_001)
  expect(await routeBotOpenInMain(other)).toBe(true)
  expect(consumePendingBotOpen(owner.webContents)).toEqual(other)
})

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

it('rejects a second review in a busy pop-out without revealing home', async () => {
  const popout = makeWindow(2)
  registerAppWindow(popout, { kind: 'tab', windowKey: 'popout', restore: 'none' })
  try {
    const target = { kind: 'chat', sessionId: 'session' } as const
    const review = { ...request, target, reviewId: 'first' }
    expect(await routeBotOpenInMain(review)).toBe(true)
    const reveal = vi.mocked(safelyRevealWindow).mockClear()
    expect(await routeBotOpenInMain({ ...review, reviewId: 'second' })).toBe(false)
    expect(reveal).not.toHaveBeenCalledWith(owner)
    expect(consumePendingBotOpen(owner.webContents)).toBeNull()
    expect(consumePendingBotOpen(popout.webContents)).toEqual(review)
  } finally {
    popout.emit('closed')
  }
})
