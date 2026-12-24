import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerAppWindow } from '../app-window-registry'
import { pdfAuthority, setPendingBotOpen } from './bot-open-pending'
import {
  consumePendingBotOpen,
  registerBotOpenRoutingIpc,
  resetBotOpenRoutingState,
  routeBotOpenInMain
} from './bot-open-routing'

vi.mock('electron', () => ({ app: {} }))
vi.mock('../app-window-routing', () => ({ ownerOf: () => 'main' }))
vi.mock('./workspace-selection', () => ({}))
vi.mock('../activation/focus-existing-window', () => ({ safelyRevealWindow: () => {} }))
const request = {
  hostId: 'local',
  homeWorkspaceKey: 'folder:home',
  botId: 'bot',
  target: { kind: 'web', url: 'https://example.org/', background: true }
} as const

let owner: BrowserWindow
let delivered: unknown[]

beforeEach(() => {
  delivered = []
  const webContents = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    getURL: () => 'app://synthetic',
    send: (_channel: string, value: unknown) => delivered.push(value)
  })
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only registry events and window liveness are needed for background routing.
  owner = window as unknown as BrowserWindow
  registerAppWindow(owner, { kind: 'main', restore: 'none' })
})

it('revokes buffered and delivered PDF turns without affecting a later turn', async () => {
  const handlers = new Map<
    string,
    (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
  >()
  registerBotOpenRoutingIpc(
    (channel, handler) => {
      handlers.set(channel, handler)
    },
    () => {}
  )
  const sender = Object.assign(new EventEmitter(), { id: 42 })
  const call = (channel: string, source: object, ...args: unknown[]): unknown => {
    const handler = handlers.get(channel)
    if (!handler) {
      throw new Error('Missing handler')
    }
    return Reflect.apply(handler, undefined, [{ sender: source }, ...args])
  }
  const file = {
    ...request,
    target: { kind: 'file', path: '/synthetic/report.pdf', pdfPage: 14, confined: true }
  }
  call('ownership:cancelPdfPageOpen', sender, 1)
  expect(await call('ownership:botOpen', sender, file, 1)).toEqual({ ok: false })
  expect(await call('ownership:botOpen', sender, file, 2)).toEqual({ ok: true })
  call('ownership:cancelPdfPageOpen', sender, 2)
  expect(consumePendingBotOpen(owner.webContents)).toBeNull()
  expect(await call('ownership:botOpen', sender, file, 3)).toEqual({ ok: true })
  const live = delivered.at(-1)
  expect(live).toMatchObject({ target: { pdfPage: 14 } })
  if (
    !live ||
    typeof live !== 'object' ||
    !('pdfPageHandle' in live) ||
    typeof live.pdfPageHandle !== 'string'
  ) {
    throw new Error('Expected main-issued handle')
  }
  call('ownership:cancelPdfPageOpen', sender, 2)
  expect(call('ownership:claimPdfPageOpen', owner.webContents, live.pdfPageHandle)).toBe(true)
  expect(call('ownership:claimPdfPageOpen', owner.webContents, live.pdfPageHandle)).toBe(false)
  expect(await call('ownership:botOpen', sender, file, 4)).toEqual({ ok: true })
  const revoked = delivered.at(-1)
  if (
    !revoked ||
    typeof revoked !== 'object' ||
    !('pdfPageHandle' in revoked) ||
    typeof revoked.pdfPageHandle !== 'string'
  ) {
    throw new Error('Expected main-issued handle')
  }
  call('ownership:cancelPdfPageOpen', sender, 4)
  expect(call('ownership:claimPdfPageOpen', owner.webContents, revoked.pdfPageHandle)).toBe(false)
  owner.webContents.isLoadingMainFrame = () => true
  expect(await call('ownership:botOpen', sender, file, 5)).toEqual({ ok: true })
  owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  owner.webContents.isLoadingMainFrame = () => false
  expect(consumePendingBotOpen(owner.webContents)).toEqual({
    ...file,
    target: { kind: 'file', path: '/synthetic/report.pdf', confined: true }
  })
  expect(await call('ownership:botOpen', owner.webContents, file, 1)).toEqual({ ok: true })
  expect(delivered.at(-1)).toMatchObject({ pdfPageSourceTurn: 1 })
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

it('preserves buffered files after page expiry or sender loss but not supersession', async () => {
  vi.useFakeTimers()
  try {
    for (const scenario of [
      'normal',
      'expiry',
      'exit',
      'reload',
      'cancel-exit',
      'expiry-cancel',
      'replacement',
      'deadline',
      'owner-same-document',
      'owner-subframe',
      'owner-nav-cancel',
      'owner-nav-cancel-exit',
      'owner-nav',
      'owner-gone'
    ]) {
      resetBotOpenRoutingState()
      const handlers = new Map<
        string,
        (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
      >()
      registerBotOpenRoutingIpc(
        (channel, handler) => handlers.set(channel, handler),
        () => {}
      )
      const sender = Object.assign(new EventEmitter(), { id: 42 })
      const call = (channel: string, ...args: unknown[]): unknown => {
        const handler = handlers.get(channel)
        if (!handler) {
          throw new Error('Missing handler')
        }
        return Reflect.apply(handler, undefined, [{ sender }, ...args])
      }
      const file = {
        ...request,
        target: { kind: 'file', path: '/synthetic/report.pdf', pdfPage: 14, confined: true }
      }
      const opening = call('ownership:botOpen', file, 1)
      vi.advanceTimersByTime(1000)
      expect(await opening).toEqual({ ok: true })
      if (scenario === 'expiry' || scenario === 'expiry-cancel' || scenario === 'replacement') {
        vi.advanceTimersByTime(29000)
      }
      if (scenario === 'cancel-exit' || scenario === 'expiry-cancel') {
        call('ownership:cancelPdfPageOpen', 1)
      }
      if (scenario === 'exit' || scenario === 'cancel-exit') {
        sender.emit('destroyed')
      }
      if (scenario === 'reload') {
        sender.emit('did-navigate')
      }
      if (scenario === 'deadline') {
        vi.advanceTimersByTime(30000)
      }
      if (scenario === 'owner-same-document') {
        owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
      }
      if (scenario === 'owner-subframe') {
        owner.webContents.emit('did-start-navigation', {
          isMainFrame: false,
          isSameDocument: false
        })
      }
      if (scenario === 'owner-nav-cancel' || scenario === 'owner-nav-cancel-exit') {
        owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
        owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
        call('ownership:cancelPdfPageOpen', 1)
        if (scenario === 'owner-nav-cancel-exit') {
          sender.emit('destroyed')
        }
      }
      if (scenario === 'owner-gone') {
        owner.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
      }
      if (scenario === 'owner-nav') {
        owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      }
      if (scenario === 'replacement') {
        expect(
          await call('ownership:botOpen', { ...file, target: { ...file.target, pdfPage: 2 } }, 2)
        ).toEqual({ ok: true })
      }
      const result = consumePendingBotOpen(owner.webContents)
      if (
        scenario === 'cancel-exit' ||
        scenario === 'expiry-cancel' ||
        scenario === 'deadline' ||
        scenario === 'owner-nav-cancel' ||
        scenario === 'owner-nav-cancel-exit'
      ) {
        expect(result).toBeNull()
      } else if (
        scenario === 'expiry' ||
        scenario === 'exit' ||
        scenario === 'reload' ||
        scenario === 'owner-nav' ||
        scenario === 'owner-gone'
      ) {
        expect(result).toEqual({
          ...file,
          target: { kind: 'file', path: '/synthetic/report.pdf', confined: true }
        })
      } else {
        expect(result?.target).toMatchObject({ pdfPage: scenario === 'replacement' ? 2 : 14 })
      }
    }
  } finally {
    resetBotOpenRoutingState()
    vi.useRealTimers()
  }
})

it('keeps an ordinary queued URL across a renderer crash but not WebContents destruction', async () => {
  expect(await routeBotOpenInMain(request)).toBe(true)
  owner.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  expect(consumePendingBotOpen(owner.webContents)).toEqual(request)
  owner.webContents.isLoadingMainFrame = () => true
  expect(await routeBotOpenInMain(request)).toBe(true)
  owner.webContents.emit('destroyed')
  expect(consumePendingBotOpen(owner.webContents)).toBeNull()
})

it('keeps an ordinary queued file across renderer crash and repeated reload', async () => {
  const file = {
    ...request,
    target: { kind: 'file', path: '/synthetic/notes.md', confined: true }
  } as const
  expect(await routeBotOpenInMain(file)).toBe(true)
  owner.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  expect(consumePendingBotOpen(owner.webContents)).toEqual(file)
})

it('keeps a citation through its expected first startup but falls back after replacement', () => {
  const sender = Object.assign(new EventEmitter(), { id: 42 })
  const handle = pdfAuthority.begin(sender, 1)
  if (!handle) {
    throw new Error('Expected a handle')
  }
  const file = {
    ...request,
    target: { kind: 'file' as const, path: '/synthetic/report.pdf', pdfPage: 14, confined: true },
    pdfPageHandle: handle
  }
  setPendingBotOpen(owner.webContents, file, true)
  owner.webContents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
  owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  expect(pdfAuthority.active(handle)).toBe(true)
  owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  expect(pdfAuthority.active(handle)).toBe(false)
  expect(consumePendingBotOpen(owner.webContents)).toEqual({
    ...request,
    target: { kind: 'file', path: '/synthetic/report.pdf', confined: true }
  })
})
