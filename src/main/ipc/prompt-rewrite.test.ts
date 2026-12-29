import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { PromptRewriteRequest } from '#shared/native-chat/input/composer/prompt-rewrite'

const rewritePromptMock = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  BrowserWindow: {},
  ipcMain: { handle: vi.fn() },
  webContents: {}
}))

vi.mock('../text-generation/requests/prompt-rewrite', () => ({
  rewritePrompt: rewritePromptMock
}))

import { registerAppWindow, resetAppWindowRegistryForTests } from '../window/app-window-registry'
import { registerPromptRewrite } from './prompt-rewrite'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

const TRUSTED_ID = 7
const COMPANION_ID = 8

class FakeWebContents extends EventEmitter {
  destroyed = false
  type: ReturnType<WebContents['getType']> = 'window'
  url = 'file:///orca/index.html'
  isDestroyed = (): boolean => this.destroyed
  getType = (): ReturnType<WebContents['getType']> => this.type
  getURL = (): string => this.url
  constructor(readonly id: number) {
    super()
  }
}

class FakeWindow extends EventEmitter {
  destroyed = false
  focused = false
  readonly webContents: FakeWebContents
  constructor(id: number) {
    super()
    this.webContents = new FakeWebContents(id)
  }
  isDestroyed = (): boolean => this.destroyed
  isFocused = (): boolean => this.focused
  close(): void {
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  }
}

function openWindow(kind: 'main' | 'dashboard', id: number): FakeWindow {
  const window = new FakeWindow(id)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registry reads only the lifecycle members FakeWindow implements.
  registerAppWindow(window as unknown as BrowserWindow, { kind, restore: 'none' })
  return window
}

function createEvent(sender: FakeWebContents): IpcMainInvokeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only sender read by isFullTrustRendererSender and the handler.
  return { sender } as unknown as IpcMainInvokeEvent
}

const REQUEST: PromptRewriteRequest = {
  id: '123e4567-e89b-12d3-a456-426614174000',
  text: 'Please tidy this draft.',
  agent: 'claude'
}

describe('prompt rewrite IPC trust boundary', () => {
  let handlers: Map<string, Handler>

  beforeEach(() => {
    resetAppWindowRegistryForTests()
    rewritePromptMock.mockReset()
    handlers = new Map()
    registerPromptRewrite(
      {
        handle: (channel, handler) => {
          handlers.set(channel, handler)
        }
      },
      { getSettings: () => getDefaultSettings('/home/test') },
      undefined
    )
  })

  afterEach(() => {
    resetAppWindowRegistryForTests()
  })

  it('rejects untrusted senders before admission or cancellation', async () => {
    const main = openWindow('main', TRUSTED_ID)
    const dashboard = openWindow('dashboard', COMPANION_ID)
    const untrusted = new FakeWebContents(99)
    const rewrite = handlers.get('nativeChat:rewritePrompt')!
    const cancel = handlers.get('nativeChat:cancelRewrite')!

    for (const sender of [dashboard.webContents, untrusted]) {
      await expect(rewrite(createEvent(sender), REQUEST)).resolves.toEqual({ status: 'invalid' })
    }
    expect(rewritePromptMock).not.toHaveBeenCalled()

    let capturedSignal: AbortSignal | undefined
    rewritePromptMock.mockImplementation(
      (_request: PromptRewriteRequest, _settings: unknown, _env: unknown, signal: AbortSignal) => {
        capturedSignal = signal
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ status: 'canceled' }), { once: true })
        })
      }
    )
    const pending = rewrite(createEvent(main.webContents), REQUEST)
    await Promise.resolve()
    expect(capturedSignal?.aborted).toBe(false)

    await cancel(createEvent(dashboard.webContents), REQUEST.id)
    expect(capturedSignal?.aborted).toBe(false)

    await cancel(createEvent(main.webContents), REQUEST.id)
    expect(capturedSignal?.aborted).toBe(true)
    await expect(pending).resolves.toEqual({ status: 'canceled' })
  })
})
