import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerAppWindow } from '../app-window-registry'
import {
  consumePendingBotOpen,
  resetBotOpenRoutingState,
  routeBotOpenInMain
} from './bot-open-routing'

vi.mock('electron', () => ({ app: {} }))
vi.mock('../app-window-routing', () => ({ ownerOf: () => 'main' }))
vi.mock('./workspace-selection', () => ({}))
vi.mock('../activation/focus-existing-window', () => ({}))
const request = {
  hostId: 'local',
  homeWorkspaceKey: 'folder:home',
  botId: 'bot',
  target: { kind: 'web', url: 'https://example.org/', background: true }
} as const

let owner: BrowserWindow

beforeEach(() => {
  const webContents = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false
  })
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only registry events and window liveness are needed for background routing.
  owner = window as unknown as BrowserWindow
  registerAppWindow(owner, { kind: 'main', restore: 'none' })
})

afterEach(() => {
  owner.emit('closed')
  resetBotOpenRoutingState()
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
