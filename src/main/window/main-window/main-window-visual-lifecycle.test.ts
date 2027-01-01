import type { BrowserWindow } from 'electron'
import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forceRepaint, installMacosVisibilityRepaint } from './main-window-visual-lifecycle'

const { mockIpcMain } = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  return {
    mockIpcMain: {
      on(channel: string, listener: (...args: unknown[]) => void): void {
        let channelListeners = listeners.get(channel)
        if (!channelListeners) {
          channelListeners = new Set()
          listeners.set(channel, channelListeners)
        }
        channelListeners.add(listener)
      },
      removeListener(channel: string, listener: (...args: unknown[]) => void): void {
        listeners.get(channel)?.delete(listener)
      },
      emit(channel: string, ...args: unknown[]): void {
        for (const listener of Array.from(listeners.get(channel) ?? [])) {
          listener(...args)
        }
      },
      clear(): void {
        listeners.clear()
      },
      listenerCount(channel: string): number {
        return listeners.get(channel)?.size ?? 0
      }
    }
  }
})

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
  nativeTheme: {
    shouldUseDarkColors: false,
    on: vi.fn(),
    removeListener: vi.fn()
  }
}))

type MockWindowHarness = {
  window: BrowserWindow
  invalidate: ReturnType<typeof vi.fn>
  getSize: ReturnType<typeof vi.fn>
  setSize: ReturnType<typeof vi.fn>
  emit: (event: string) => void
  webContents: {
    isDestroyed: ReturnType<typeof vi.fn>
    invalidate: ReturnType<typeof vi.fn>
  }
}

function createMockWindow(options?: {
  destroyed?: boolean
  webContentsDestroyed?: boolean
}): MockWindowHarness {
  const listeners = new Map<string, Set<() => void>>()
  const invalidate = vi.fn()
  const getSize = vi.fn().mockReturnValue([1200, 800])
  const setSize = vi.fn()
  const webContents = {
    isDestroyed: vi.fn().mockReturnValue(options?.webContentsDestroyed === true),
    invalidate
  }
  const win = {
    isDestroyed: vi.fn().mockReturnValue(options?.destroyed === true),
    isMaximized: vi.fn().mockReturnValue(false),
    isFullScreen: vi.fn().mockReturnValue(false),
    getSize,
    setSize,
    on: vi.fn((event: string, listener: () => void) => {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(listener)
    }),
    get webContents(): typeof webContents {
      if (options?.destroyed) {
        throw new Error('Object has been destroyed')
      }
      return webContents
    }
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the BrowserWindow members exercised by these unit tests
    window: win as unknown as BrowserWindow,
    invalidate,
    getSize,
    setSize,
    emit: (event: string) => {
      for (const listener of Array.from(listeners.get(event) ?? [])) {
        listener()
      }
    },
    webContents
  }
}

describe('main-window visual lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockIpcMain.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    mockIpcMain.clear()
  })

  it.each(['24.6.0', '25.0.0'])(
    'invalidates without mutating window bounds on Darwin %s',
    (darwinRelease) => {
      vi.spyOn(os, 'release').mockReturnValue(darwinRelease)
      const harness = createMockWindow()

      forceRepaint(harness.window)
      vi.advanceTimersByTime(500)

      expect(harness.invalidate).toHaveBeenCalledTimes(1)
      expect(harness.setSize).not.toHaveBeenCalled()
      expect(harness.getSize).not.toHaveBeenCalled()
    }
  )

  it('invalidates macOS reveal events without setSize and cleans up on close', () => {
    vi.spyOn(os, 'release').mockReturnValue('24.6.0')
    const harness = createMockWindow()

    installMacosVisibilityRepaint(harness.window)

    mockIpcMain.emit('ui:window-revealed', { sender: {} })
    expect(harness.invalidate).not.toHaveBeenCalled()

    mockIpcMain.emit('ui:window-revealed', { sender: harness.webContents })
    vi.advanceTimersByTime(500)
    expect(harness.invalidate).toHaveBeenCalledTimes(1)

    harness.emit('focus')
    expect(harness.invalidate).toHaveBeenCalledTimes(2)

    harness.emit('show')
    expect(harness.invalidate).toHaveBeenCalledTimes(3)
    vi.advanceTimersByTime(250)
    expect(harness.invalidate).toHaveBeenCalledTimes(4)
    vi.advanceTimersByTime(250)

    harness.emit('restore')
    expect(harness.invalidate).toHaveBeenCalledTimes(5)
    harness.emit('closed')
    vi.advanceTimersByTime(500)

    expect(harness.invalidate).toHaveBeenCalledTimes(5)
    expect(mockIpcMain.listenerCount('ui:window-revealed')).toBe(0)
    expect(harness.setSize).not.toHaveBeenCalled()
  })

  it('ignores destroyed windows and destroyed webContents without throwing', () => {
    const destroyedWindow = createMockWindow({ destroyed: true })
    const destroyedContents = createMockWindow({ webContentsDestroyed: true })

    expect(() => forceRepaint(destroyedWindow.window)).not.toThrow()
    expect(() => forceRepaint(destroyedContents.window)).not.toThrow()
    vi.advanceTimersByTime(500)

    expect(destroyedWindow.invalidate).not.toHaveBeenCalled()
    expect(destroyedWindow.setSize).not.toHaveBeenCalled()
    expect(destroyedContents.invalidate).not.toHaveBeenCalled()
    expect(destroyedContents.setSize).not.toHaveBeenCalled()
  })
})
