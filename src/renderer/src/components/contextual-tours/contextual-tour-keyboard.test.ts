// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type MockTourKeyboardStoreState = {
  activeContextualTourId: string | null
  activeContextualTourStepIndex: number
  activeWorktreeId: string | null
  activeGroupIdByWorktree: Record<string, string>
  activeTabId: string | null
  activeTabType: 'terminal' | 'browser' | 'editor'
  keybindings: Record<string, unknown>
}

const { runActiveNativeChatSplitMock, requestActiveTerminalPaneSplitMock, storeState } = vi.hoisted(
  () => {
    const initialStoreState: MockTourKeyboardStoreState = {
      activeContextualTourId: 'workspace-agent-sessions',
      activeContextualTourStepIndex: 1,
      activeWorktreeId: 'wt-1',
      activeGroupIdByWorktree: { 'wt-1': 'group-1' },
      activeTabId: 'tab-1',
      activeTabType: 'terminal',
      keybindings: {}
    }
    return {
      runActiveNativeChatSplitMock: vi.fn(() => true),
      requestActiveTerminalPaneSplitMock: vi.fn(),
      storeState: initialStoreState
    }
  }
)

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => storeState
  }
}))

vi.mock('@/lib/keyboard/shortcut-platform', () => ({
  getShortcutPlatform: () => 'darwin' as const
}))

vi.mock('@/components/native-chat/pane/routing/native-chat-layout-actions', () => ({
  runActiveNativeChatSplit: runActiveNativeChatSplitMock
}))

vi.mock('@/components/tab-bar/pane-actions/request-active-terminal-pane-split', () => ({
  requestActiveTerminalPaneSplit: requestActiveTerminalPaneSplitMock
}))

import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import {
  handleContextualTourGlobalKeyDown,
  handleContextualTourOverlayKeyDown
} from './contextual-tour-keyboard'

function mountTourOverlay(): { panel: HTMLElement; button: HTMLButtonElement } {
  const overlay = document.createElement('div')
  overlay.setAttribute('data-contextual-tour-overlay', 'workspace-agent-sessions')
  const panel = document.createElement('section')
  panel.setAttribute('data-contextual-tour-panel', 'workspace-agent-sessions')
  panel.setAttribute('role', 'dialog')
  const button = document.createElement('button')
  button.type = 'button'
  panel.appendChild(button)
  overlay.appendChild(panel)
  document.body.appendChild(overlay)
  return { panel, button }
}

function createCmdDEvent(target: EventTarget, options: { shiftKey?: boolean } = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'd',
    code: 'KeyD',
    metaKey: true,
    shiftKey: options.shiftKey ?? false,
    bubbles: true,
    cancelable: true
  })
  Object.defineProperty(event, 'target', { value: target })
  return event
}

describe('handleContextualTourGlobalKeyDown split shortcuts', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    runActiveNativeChatSplitMock.mockClear()
    runActiveNativeChatSplitMock.mockReturnValue(true)
    requestActiveTerminalPaneSplitMock.mockClear()
    storeState.activeContextualTourId = 'workspace-agent-sessions'
    storeState.activeContextualTourStepIndex = 1 // agent-sessions-split-chat
    storeState.activeWorktreeId = 'wt-1'
    storeState.activeGroupIdByWorktree = { 'wt-1': 'group-1' }
    storeState.activeTabId = 'tab-1'
    storeState.keybindings = {}
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('splits the active chat pane right on Cmd+D when focus is on the tour callout', () => {
    const { button } = mountTourOverlay()
    const event = createCmdDEvent(button)
    const stopPropagation = vi.spyOn(event, 'stopPropagation')
    const stopImmediatePropagation = vi.spyOn(event, 'stopImmediatePropagation')

    handleContextualTourGlobalKeyDown(event)

    expect(runActiveNativeChatSplitMock).toHaveBeenCalledWith('wt-1', 'group-1', 'right')
    expect(event.defaultPrevented).toBe(true)
    expect(stopPropagation).toHaveBeenCalled()
    expect(stopImmediatePropagation).toHaveBeenCalled()
  })

  it('splits the active terminal pane on Cmd+D when on the terminal split tour step', () => {
    storeState.activeContextualTourStepIndex = 2 // agent-sessions-split
    const { button } = mountTourOverlay()
    const event = createCmdDEvent(button)

    handleContextualTourGlobalKeyDown(event)

    expect(requestActiveTerminalPaneSplitMock).toHaveBeenCalledWith({
      tabId: 'tab-1',
      direction: 'vertical'
    })
    expect(event.defaultPrevented).toBe(true)
  })

  it('yields Cmd+D to a focused xterm textarea on the terminal split tour step', () => {
    storeState.activeContextualTourStepIndex = 2 // agent-sessions-split
    mountTourOverlay()
    const xtermTextarea = document.createElement('textarea')
    xtermTextarea.className = 'xterm-helper-textarea'
    document.body.appendChild(xtermTextarea)
    const event = createCmdDEvent(xtermTextarea)

    handleContextualTourGlobalKeyDown(event)

    expect(requestActiveTerminalPaneSplitMock).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it('does not steal Cmd+D from Monaco editors or unrelated text inputs', () => {
    mountTourOverlay()

    const monaco = document.createElement('div')
    monaco.className = 'monaco-editor'
    const monacoInput = document.createElement('textarea')
    monaco.appendChild(monacoInput)
    document.body.appendChild(monaco)

    const monacoEvent = createCmdDEvent(monacoInput)
    handleContextualTourGlobalKeyDown(monacoEvent)
    expect(runActiveNativeChatSplitMock).not.toHaveBeenCalled()
    expect(monacoEvent.defaultPrevented).toBe(false)

    const searchInput = document.createElement('input')
    document.body.appendChild(searchInput)
    const inputEvent = createCmdDEvent(searchInput)
    handleContextualTourGlobalKeyDown(inputEvent)
    expect(runActiveNativeChatSplitMock).not.toHaveBeenCalled()
    expect(inputEvent.defaultPrevented).toBe(false)
  })

  it('yields Cmd+D to floating workspace surfaces and non-terminal active tabs', () => {
    mountTourOverlay()

    const floatingFrame = document.createElement('div')
    floatingFrame.setAttribute('data-floating-workspace-surface-frame', '')
    const floatingChat = document.createElement('div')
    floatingChat.setAttribute('data-native-chat-root', 'true')
    const floatingComposer = document.createElement('textarea')
    floatingChat.appendChild(floatingComposer)
    floatingFrame.appendChild(floatingChat)
    document.body.appendChild(floatingFrame)

    const floatingEvent = createCmdDEvent(floatingComposer)
    handleContextualTourGlobalKeyDown(floatingEvent)
    expect(runActiveNativeChatSplitMock).not.toHaveBeenCalled()
    expect(floatingEvent.defaultPrevented).toBe(false)

    storeState.activeContextualTourStepIndex = 2 // agent-sessions-split
    storeState.activeTabType = 'browser'
    const browserEvent = createCmdDEvent(document.body)
    handleContextualTourGlobalKeyDown(browserEvent)
    expect(requestActiveTerminalPaneSplitMock).not.toHaveBeenCalled()
    expect(browserEvent.defaultPrevented).toBe(false)
  })

  it('does not dismiss on Escape in overlay keydown when defaultPrevented or IME-owned', () => {
    const { panel } = mountTourOverlay()
    const dismissButton = document.createElement('button')
    dismissButton.setAttribute('data-contextual-tour-dismiss', '')
    const onDismiss = vi.fn()
    dismissButton.addEventListener('click', onDismiss)
    panel.appendChild(dismissButton)
    const overlay = document.querySelector<HTMLDivElement>('[data-contextual-tour-overlay]')
    if (!overlay) {
      throw new Error('Expected tour overlay element')
    }

    const dispatchOverlayEscape = (event: {
      defaultPrevented: boolean
      nativeEvent: KeyboardEvent
    }): void => {
      const synthetic = {
        key: 'Escape',
        ...event,
        currentTarget: overlay,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn()
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler only reads Escape, defaultPrevented, nativeEvent, currentTarget, preventDefault, stopPropagation.
      const reactEvent = synthetic as unknown as ReactKeyboardEvent<HTMLDivElement>
      handleContextualTourOverlayKeyDown(reactEvent)
    }

    dispatchOverlayEscape({
      defaultPrevented: true,
      nativeEvent: new KeyboardEvent('keydown', { key: 'Escape' })
    })
    expect(onDismiss).not.toHaveBeenCalled()

    dispatchOverlayEscape({
      defaultPrevented: false,
      nativeEvent: new KeyboardEvent('keydown', { key: 'Escape', isComposing: true })
    })
    expect(onDismiss).not.toHaveBeenCalled()
  })
})
