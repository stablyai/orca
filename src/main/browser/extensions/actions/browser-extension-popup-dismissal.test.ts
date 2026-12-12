import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { allWebContents, agentInjecting, FakeWebContentsView } = vi.hoisted(() => {
  class FakeView {
    constructor(readonly webContents: unknown) {}
  }
  const allWebContents: unknown[] = []
  return {
    allWebContents,
    agentInjecting: new Set<unknown>(),
    FakeWebContentsView: FakeView
  }
})
vi.mock('electron', () => ({
  webContents: { getAllWebContents: () => allWebContents },
  WebContentsView: FakeWebContentsView
}))
vi.mock('../../cdp/input/agent-input-injection', () => ({
  isAgentInjectingInput: (contents: unknown) => agentInjecting.has(contents)
}))

import {
  BROWSER_EXTENSION_POPUP_FOCUS_SETTLE_MS,
  watchBrowserExtensionPopupDismissal
} from './browser-extension-popup-dismissal'

class FakeContents extends EventEmitter {
  constructor(readonly hostWebContents: FakeContents | null = null) {
    super()
  }
  isDestroyed(): boolean {
    return false
  }
}

class FakeWindow extends EventEmitter {
  focused = false
  readonly webContents = new FakeContents()
  readonly devTools = new FakeContents()
  readonly contentView = { children: [{}, new FakeWebContentsView(this.devTools)] }
  isFocused(): boolean {
    return this.focused
  }
  isDestroyed(): boolean {
    return false
  }
}

function setup(): {
  popup: FakeWindow
  main: FakeWindow
  page: FakeContents
  dismiss: ReturnType<typeof vi.fn>
} {
  const popup = new FakeWindow()
  const main = new FakeWindow()
  const page = new FakeContents(main.webContents)
  allWebContents.splice(0, allWebContents.length, main.webContents, page, popup.webContents)
  const dismiss = vi.fn()
  watchBrowserExtensionPopupDismissal(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watcher uses only events, isFocused, isDestroyed and webContents, which the fakes provide.
    popup as unknown as Electron.BrowserWindow,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    main as unknown as Electron.BrowserWindow,
    dismiss
  )
  popup.focused = true
  return { popup, main, page, dismiss }
}

/** The popup blurs and, as the window manager settles, `next` gets focus (or nothing of Orca's). */
function moveFocus(popup: FakeWindow, next: FakeWindow | null): void {
  popup.focused = false
  popup.emit('blur')
  if (next) {
    next.focused = true
    next.emit('focus')
  }
  vi.advanceTimersByTime(BROWSER_EXTENSION_POPUP_FOCUS_SETTLE_MS)
}

describe('watchBrowserExtensionPopupDismissal', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    agentInjecting.clear()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('closes on any blur outside Linux', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const { popup, main, dismiss } = setup()
    popup.emit('blur')
    expect(dismiss).toHaveBeenCalledTimes(1)
    main.webContents.emit('before-mouse-event', {}, { type: 'mouseDown' })
    expect(dismiss).toHaveBeenCalledTimes(1)
  })

  describe('on Linux', () => {
    beforeEach(() => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    })

    it('stays open when focus-follows-mouse hands focus to Orca without a press', () => {
      const { popup, main, dismiss } = setup()
      moveFocus(popup, main)
      expect(dismiss).not.toHaveBeenCalled()
    })

    it('closes on a press in Orca or one of its pages, but not on a key release', () => {
      const { popup, main, page, dismiss } = setup()
      moveFocus(popup, main)
      main.webContents.emit('input-event', {}, { type: 'keyUp' })
      main.webContents.emit('before-mouse-event', {}, { type: 'mouseMove' })
      expect(dismiss).not.toHaveBeenCalled()
      page.emit('before-mouse-event', {}, { type: 'mouseDown' })
      expect(dismiss).toHaveBeenCalledTimes(1)
      main.webContents.emit('input-event', {}, { type: 'rawKeyDown' })
      expect(dismiss).toHaveBeenCalledTimes(2)
    })

    it('closes on a press in a docked DevTools pane', () => {
      const { popup, main, dismiss } = setup()
      moveFocus(popup, main)
      main.devTools.emit('before-mouse-event', {}, { type: 'mouseDown' })
      expect(dismiss).toHaveBeenCalledTimes(1)
    })

    it('ignores presses an agent injects into a page', () => {
      const { popup, main, page, dismiss } = setup()
      moveFocus(popup, main)
      agentInjecting.add(page)
      page.emit('before-mouse-event', {}, { type: 'mouseDown' })
      page.emit('input-event', {}, { type: 'keyDown' })
      expect(dismiss).not.toHaveBeenCalled()
      agentInjecting.delete(page)
      page.emit('before-mouse-event', {}, { type: 'mouseDown' })
      expect(dismiss).toHaveBeenCalledTimes(1)
    })

    it('ignores the releases and typed character that follow the press that opened it', () => {
      const { main, dismiss } = setup()
      for (const type of ['mouseUp', 'keyUp', 'char', 'touchEnd', 'pointerUp']) {
        main.webContents.emit('before-mouse-event', {}, { type })
        main.webContents.emit('input-event', {}, { type })
      }
      expect(dismiss).not.toHaveBeenCalled()
    })

    it('ignores presses inside the popup itself', () => {
      const { popup, dismiss } = setup()
      popup.webContents.emit('before-mouse-event', {}, { type: 'mouseDown' })
      expect(dismiss).not.toHaveBeenCalled()
    })

    it('closes once focus settles in another app', () => {
      const { popup, dismiss } = setup()
      moveFocus(popup, null)
      expect(dismiss).toHaveBeenCalledTimes(1)
    })

    it('closes when focus leaves Orca after the pointer crossed its window', () => {
      const { popup, main, dismiss } = setup()
      moveFocus(popup, main)
      main.focused = false
      main.emit('blur')
      vi.advanceTimersByTime(BROWSER_EXTENSION_POPUP_FOCUS_SETTLE_MS)
      expect(dismiss).toHaveBeenCalledTimes(1)
    })

    it('stops listening once the popup closes', () => {
      const { popup, main, dismiss } = setup()
      popup.emit('closed')
      main.webContents.emit('before-mouse-event', {}, { type: 'mouseDown' })
      main.emit('blur')
      vi.advanceTimersByTime(BROWSER_EXTENSION_POPUP_FOCUS_SETTLE_MS)
      expect(dismiss).not.toHaveBeenCalled()
      expect(main.listenerCount('blur')).toBe(0)
    })
  })
})
