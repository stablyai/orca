// @vitest-environment happy-dom
import { createPortal } from 'react-dom'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { isTerminalCursorBlinkSuspended } from '@/lib/pane-manager/pane-focus/pane-cursor-blink-suspension'
import { primeTerminalWebglAddon } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-addon-loader'
import { isTerminalWebglAttached } from '@/lib/pane-manager/terminal-rendering/pane-webgl-renderer'
import { presentPaneViewport } from '@/lib/pane-manager/terminal-rendering/pane-viewport-present'
import {
  hideTerminalVisibility,
  recoverVisibleTerminalWindowWake,
  resumeTerminalVisibility
} from '../viewport/visibility/terminal-visibility-resume'
import { NativeChatPaneCover } from './NativeChatPaneCover'

vi.mock('@xterm/addon-webgl', () => {
  class StubWebglAddon {
    _renderer = {
      _gl: {
        isContextLost: () => false,
        getExtension: () => null
      }
    }
    activate(): void {}
    dispose(): void {}
    onContextLoss(): { dispose: () => void } {
      return { dispose: () => {} }
    }
    onAddTextureAtlasCanvas(): { dispose: () => void } {
      return { dispose: () => {} }
    }
    onChangeTextureAtlas(): { dispose: () => void } {
      return { dispose: () => {} }
    }
    clearTextureAtlas(): void {}
  }
  return { WebglAddon: StubWebglAddon }
})

type RenderServicePauseState = {
  _isPaused?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isRenderServicePauseState(value: unknown): value is RenderServicePauseState {
  return isRecord(value) && (value._isPaused === undefined || typeof value._isPaused === 'boolean')
}

function getRenderService(terminal: unknown): RenderServicePauseState {
  if (
    !isRecord(terminal) ||
    !isRecord(terminal._core) ||
    !isRenderServicePauseState(terminal._core._renderService)
  ) {
    throw new Error('Expected opened terminal _renderService')
  }
  return terminal._core._renderService
}

function attachLayoutRects(container: HTMLElement): void {
  Object.defineProperty(container, 'getClientRects', {
    configurable: true,
    value: () => {
      for (let current: HTMLElement | null = container; current; current = current.parentElement) {
        if (window.getComputedStyle(current).display === 'none') {
          return []
        }
      }
      return [{ width: 400, height: 300 }]
    }
  })
}

function createMountedPane(options?: { retainHiddenWebgl?: boolean }): {
  host: HTMLDivElement
  manager: PaneManager
  pane: ManagedPane
  xtermContainer: HTMLElement
} {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const manager = new PaneManager(host, {
    linkOpenHint: () => '',
    retainHiddenWebgl: options?.retainHiddenWebgl ?? true,
    terminalGpuAcceleration: 'on',
    terminalOptions: () => ({ cursorBlink: true })
  })
  const pane = manager.createInitialPane({ focus: false })
  attachLayoutRects(pane.container)
  const xtermContainer = pane.container.querySelector<HTMLElement>(':scope > .xterm-container')
  if (!xtermContainer) {
    throw new Error('Expected PaneManager to mount .xterm-container inside pane.container')
  }
  return { host, manager, pane, xtermContainer }
}

function renderCoverInPane(pane: ManagedPane) {
  return render(
    createPortal(
      <NativeChatPaneCover pane={pane}>
        <div data-testid="chat-content">chat</div>
      </NativeChatPaneCover>,
      pane.container
    )
  )
}

describe('NativeChatPaneCover rendering and focus lifecycle', () => {
  const cleanups: (() => void)[] = []

  const originalGetContext = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    'getContext'
  )

  beforeAll(async () => {
    await primeTerminalWebglAddon()
  })

  beforeEach(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: () => ({ measureText: () => ({ width: 10 }) })
    })
  })

  afterEach(() => {
    cleanup()
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
    if (originalGetContext) {
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', originalGetContext)
    }
    vi.restoreAllMocks()
  })

  it('runs mount blur before inert/display:none and restores display/inert before focus on unmount', () => {
    const { host, manager, pane, xtermContainer } = createMountedPane()
    cleanups.push(() => {
      manager.destroy()
      host.remove()
    })

    const terminalElement = pane.terminal.element
    if (!terminalElement) {
      throw new Error('Expected opened terminal.element')
    }
    expect(isTerminalWebglAttached(pane.terminal)).toBe(true)
    expect(pane.terminal.options.cursorBlink).toBe(true)

    const order: string[] = []
    const originalBlur = pane.terminal.blur.bind(pane.terminal)
    const originalFocus = pane.terminal.focus.bind(pane.terminal)
    pane.terminal.blur = () => {
      order.push(
        `blur:inert=${terminalElement.inert}:display=${xtermContainer.style.display || 'shown'}`
      )
      originalBlur()
    }
    pane.terminal.focus = () => {
      order.push(
        `focus:inert=${terminalElement.inert}:display=${xtermContainer.style.display || 'shown'}`
      )
      originalFocus()
    }

    terminalElement.tabIndex = -1
    terminalElement.focus()
    expect(terminalElement.contains(document.activeElement)).toBe(true)

    const view = renderCoverInPane(pane)
    const cover = pane.container.querySelector<HTMLElement>('.native-chat-pane-shell')
    expect(cover).not.toBeNull()
    expect(document.activeElement).toBe(cover)
    expect(order).toEqual(['blur:inert=false:display=shown'])
    expect(terminalElement.inert).toBe(true)
    expect(xtermContainer.style.display).toBe('none')
    expect(isTerminalCursorBlinkSuspended(pane.terminal, 'chat-cover')).toBe(true)
    expect(pane.terminal.options.cursorBlink).toBe(false)

    // Presenting a chat-covered display:none pane must preserve xterm's pause latch and skip 16-frame rAF retries.
    const renderService = getRenderService(pane.terminal)
    renderService._isPaused = true
    const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame')
    presentPaneViewport(pane)
    expect(renderService._isPaused).toBe(true)
    expect(rafSpy).not.toHaveBeenCalled()
    rafSpy.mockRestore()
    renderService._isPaused = false

    view.unmount()
    expect(order).toEqual(['blur:inert=false:display=shown', 'focus:inert=false:display=shown'])
    expect(xtermContainer.style.display).toBe('')
    expect(terminalElement.inert).toBe(false)
    expect(isTerminalCursorBlinkSuspended(pane.terminal)).toBe(false)
    expect(pane.terminal.options.cursorBlink).toBe(true)
  })

  it('keeps retained and detached WebGL deferred across worktree hide/return while covered, then resumes on uncover', () => {
    const retained = createMountedPane({ retainHiddenWebgl: true })
    const detached = createMountedPane({ retainHiddenWebgl: false })
    cleanups.push(() => {
      retained.manager.destroy()
      retained.host.remove()
      detached.manager.destroy()
      detached.host.remove()
    })

    const retainedCover = renderCoverInPane(retained.pane)
    const detachedCover = renderCoverInPane(detached.pane)

    retained.manager.suspendRendering()
    detached.manager.suspendRendering()
    expect(retained.manager.hasWebglRenderer(retained.pane.id)).toBe(true)
    expect(detached.manager.hasWebglRenderer(detached.pane.id)).toBe(false)
    expect(isTerminalCursorBlinkSuspended(retained.pane.terminal, 'visibility')).toBe(true)
    expect(isTerminalCursorBlinkSuspended(retained.pane.terminal, 'chat-cover')).toBe(true)

    // Worktree returns while chat cover is still mounted: neither pane may wake WebGL or blink.
    retained.manager.resumeRendering()
    detached.manager.resumeRendering()
    expect(retained.manager.getRenderingDiagnostics()[0]?.webglAttachmentDeferred).toBe(true)
    expect(detached.manager.getRenderingDiagnostics()[0]?.webglAttachmentDeferred).toBe(true)
    expect(detached.manager.hasWebglRenderer(detached.pane.id)).toBe(false)
    expect(isTerminalCursorBlinkSuspended(retained.pane.terminal, 'visibility')).toBe(true)
    expect(isTerminalCursorBlinkSuspended(retained.pane.terminal, 'chat-cover')).toBe(true)
    expect(retained.pane.terminal.options.cursorBlink).toBe(false)

    // Window wake while still covered also skips the covered pane.
    recoverVisibleTerminalWindowWake({
      manager: detached.manager,
      isActive: true,
      isChatViewMode: true,
      clearGlyphAtlases: false
    })
    expect(detached.manager.hasWebglRenderer(detached.pane.id)).toBe(false)
    expect(detached.manager.getRenderingDiagnostics()[0]?.webglAttachmentDeferred).toBe(true)

    // Uncover while visible: both panes clear deferral, resume WebGL, and restore blink.
    retainedCover.unmount()
    detachedCover.unmount()
    expect(retained.manager.getRenderingDiagnostics()[0]?.webglAttachmentDeferred).toBe(false)
    expect(retained.manager.hasWebglRenderer(retained.pane.id)).toBe(true)
    expect(isTerminalCursorBlinkSuspended(retained.pane.terminal)).toBe(false)
    expect(retained.pane.terminal.options.cursorBlink).toBe(true)

    expect(detached.manager.getRenderingDiagnostics()[0]?.webglAttachmentDeferred).toBe(false)
    expect(detached.manager.hasWebglRenderer(detached.pane.id)).toBe(true)
    expect(isTerminalCursorBlinkSuspended(detached.pane.terminal)).toBe(false)
    expect(detached.pane.terminal.options.cursorBlink).toBe(true)
  })

  it('does not wake deferred WebGL or clear hidden render pause when uncovered under a hidden ancestor', () => {
    const { host, manager, pane } = createMountedPane({ retainHiddenWebgl: false })
    cleanups.push(() => {
      manager.destroy()
      host.remove()
    })

    const cover = renderCoverInPane(pane)
    manager.suspendRendering()
    manager.resumeRendering()
    expect(manager.getRenderingDiagnostics()[0]?.webglAttachmentDeferred).toBe(true)
    expect(manager.hasWebglRenderer(pane.id)).toBe(false)

    // Hide ancestor and simulate xterm's IntersectionObserver render pause.
    host.style.display = 'none'
    const renderService = getRenderService(pane.terminal)
    renderService._isPaused = true

    cover.unmount()
    expect(manager.getRenderingDiagnostics()[0]?.webglAttachmentDeferred).toBe(true)
    expect(manager.hasWebglRenderer(pane.id)).toBe(false)
    expect(renderService._isPaused).toBe(true)

    // Returning to the tab via light tab resume must still restore a pane deferred while covered.
    host.style.display = ''
    resumeTerminalVisibility({
      manager,
      isActive: true,
      isChatViewMode: false,
      wasVisible: false,
      shouldUseLightTabResume: true,
      captureViewportPositions: () => new Map(),
      withSuppressedScrollTracking: (callback) => callback()
    })
    expect(manager.getRenderingDiagnostics()[0]?.webglAttachmentDeferred).toBe(false)
    expect(manager.hasWebglRenderer(pane.id)).toBe(true)
    expect(isTerminalCursorBlinkSuspended(pane.terminal)).toBe(false)
  })

  it('suspends and restores WebGL cursor blink across same-worktree tab switches while honoring chat cover', () => {
    const { host, manager, pane } = createMountedPane({ retainHiddenWebgl: true })
    cleanups.push(() => {
      manager.destroy()
      host.remove()
    })

    expect(manager.hasWebglRenderer(pane.id)).toBe(true)
    expect(pane.terminal.options.cursorBlink).toBe(true)

    const hidden = hideTerminalVisibility({
      manager,
      wasVisible: true,
      wasWorktreeActive: true,
      isWorktreeActive: true,
      hasCompletedVisibleResume: true,
      captureViewportPositions: () => new Map()
    })
    expect(hidden).toEqual({ hiddenReason: 'tab', renderingSuspended: false })
    expect(isTerminalCursorBlinkSuspended(pane.terminal, 'visibility')).toBe(true)
    expect(pane.terminal.options.cursorBlink).toBe(false)

    resumeTerminalVisibility({
      manager,
      isActive: true,
      isChatViewMode: false,
      wasVisible: false,
      shouldUseLightTabResume: true,
      captureViewportPositions: () => new Map(),
      withSuppressedScrollTracking: (callback) => callback()
    })
    expect(isTerminalCursorBlinkSuspended(pane.terminal)).toBe(false)
    expect(pane.terminal.options.cursorBlink).toBe(true)

    // Repeat while covered: light resume releases 'visibility' but keeps blink parked for 'chat-cover'.
    const cover = renderCoverInPane(pane)
    expect(isTerminalCursorBlinkSuspended(pane.terminal, 'chat-cover')).toBe(true)

    hideTerminalVisibility({
      manager,
      wasVisible: true,
      wasWorktreeActive: true,
      isWorktreeActive: true,
      hasCompletedVisibleResume: true,
      captureViewportPositions: () => new Map()
    })
    expect(isTerminalCursorBlinkSuspended(pane.terminal, 'visibility')).toBe(true)
    expect(isTerminalCursorBlinkSuspended(pane.terminal, 'chat-cover')).toBe(true)

    resumeTerminalVisibility({
      manager,
      isActive: true,
      isChatViewMode: true,
      wasVisible: false,
      shouldUseLightTabResume: true,
      captureViewportPositions: () => new Map(),
      withSuppressedScrollTracking: (callback) => callback()
    })
    expect(isTerminalCursorBlinkSuspended(pane.terminal, 'visibility')).toBe(false)
    expect(isTerminalCursorBlinkSuspended(pane.terminal, 'chat-cover')).toBe(true)
    expect(pane.terminal.options.cursorBlink).toBe(false)

    cover.unmount()
    expect(isTerminalCursorBlinkSuspended(pane.terminal)).toBe(false)
    expect(pane.terminal.options.cursorBlink).toBe(true)
  })
})
