import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActivityWindow } from './main-window-activity'

const handlers = new Map<string, (event?: unknown) => unknown>()
const fromWebContents = vi.fn()

vi.mock('electron', () => ({
  BrowserWindow: {
    fromWebContents: (...args: unknown[]) => fromWebContents(...args)
  },
  ipcMain: {
    handle: (channel: string, handler: (event?: unknown) => unknown) => {
      handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel)
    }
  }
}))

function createFakeActivityWindow(opts?: {
  visible?: boolean
  minimized?: boolean
  focused?: boolean
}) {
  const listeners = new Map<string, (() => void)[]>()
  const sent: { channel: string; value: boolean }[] = []
  const state = {
    destroyed: false,
    visible: opts?.visible ?? true,
    minimized: opts?.minimized ?? false,
    focused: opts?.focused ?? false
  }
  const win: ActivityWindow & {
    state: typeof state
    sent: typeof sent
    emit: (event: string) => void
  } = {
    state,
    sent,
    isDestroyed: () => state.destroyed,
    isFocused: () => state.focused,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    on: (event, listener) => {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
    },
    once: (event, listener) => {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
    },
    webContents: {
      isDestroyed: () => state.destroyed,
      send: (channel, value) => {
        sent.push({ channel, value })
      }
    },
    emit: (event) => {
      for (const listener of listeners.get(event) ?? []) {
        listener()
      }
    }
  }
  return win
}

describe('main-window-activity per-window first-show tracking', () => {
  beforeEach(() => {
    vi.resetModules()
    handlers.clear()
    fromWebContents.mockReset()
  })

  it('classifies never-shown primary and secondary windows as hidden even when Windows reports isVisible() true', async () => {
    const { attachWindowActivityRelay, installMainWindowActivityRelay } =
      await import('./main-window-activity')

    const primary = createFakeActivityWindow({ visible: true, minimized: false, focused: false })
    const secondary = createFakeActivityWindow({ visible: true, minimized: false, focused: false })
    const primarySender = { id: 1 }
    const secondarySender = { id: 2 }
    fromWebContents.mockImplementation((sender) =>
      sender === primarySender ? primary : sender === secondarySender ? secondary : null
    )

    const primaryRelay = installMainWindowActivityRelay(primary)
    attachWindowActivityRelay(secondary)

    const isShownHandler = handlers.get('window:isShown')!
    const isActiveHandler = handlers.get('window:isActive')!

    // Never-shown background windows stay false even though isVisible() reports true.
    expect(isShownHandler({ sender: primarySender })).toBe(false)
    expect(isShownHandler({ sender: secondarySender })).toBe(false)
    expect(isActiveHandler({ sender: primarySender })).toBe(false)

    // Showing the primary window marks ONLY the primary window shown and relays true immediately.
    primary.emit('show')
    expect(isShownHandler({ sender: primarySender })).toBe(true)
    expect(isShownHandler({ sender: secondarySender })).toBe(false)
    expect(primary.sent).toContainEqual({ channel: 'window:shown-changed', value: true })

    // Restoring/focusing the secondary window updates its own first-show state before relaying.
    secondary.state.focused = true
    secondary.emit('focus')
    expect(isShownHandler({ sender: secondarySender })).toBe(true)
    expect(isActiveHandler({ sender: secondarySender })).toBe(true)
    expect(secondary.sent).toContainEqual({ channel: 'window:shown-changed', value: true })

    // Minimizing relays false; restoring relays true.
    secondary.state.minimized = true
    secondary.emit('minimize')
    expect(isShownHandler({ sender: secondarySender })).toBe(false)
    expect(secondary.sent.at(-1)).toEqual({ channel: 'window:shown-changed', value: false })

    primaryRelay.dispose()
    secondary.emit('closed')
  })
})
