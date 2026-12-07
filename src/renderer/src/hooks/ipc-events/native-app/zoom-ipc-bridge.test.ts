// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installAppKeyboardRouter } from '@/lib/keyboard/app-keyboard-router'
import { subscribeTerminalZoom } from '@/app-shell/chrome/zoom-dispatch'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store/index'
import { registerZoomIpcBridge } from './zoom-ipc-bridge'

const isMac = navigator.userAgent.includes('Mac')
const mod = isMac ? { metaKey: true } : { ctrlKey: true }

describe('secondary full window renderer zoom routing', () => {
  const unsubs: (() => void)[] = []
  let previousApi: typeof window.api | undefined
  let zoomLevel = 0
  let uiSet: ReturnType<typeof vi.fn>
  let setZoomLevel: ReturnType<typeof vi.fn>
  let setSandboxedFrameFocused: ReturnType<typeof vi.fn>

  function installWindowApi(windowKind: 'main' | 'workspace') {
    zoomLevel = 0
    uiSet = vi.fn(async () => {})
    setZoomLevel = vi.fn((level: number) => {
      zoomLevel = level
    })
    setSandboxedFrameFocused = vi.fn()
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: {
        ownership: { windowKey: windowKind === 'main' ? 'main' : 'win-ws-1', windowKind },
        ui: {
          onTerminalZoom: vi.fn(() => () => {}),
          getZoomLevel: () => zoomLevel,
          setZoomLevel,
          setSandboxedFrameFocused,
          syncTrafficLights: vi.fn(),
          set: uiSet
        }
      }
    })
  }

  function press(
    target: EventTarget,
    init: KeyboardEventInit
  ): { event: KeyboardEvent; prevented: boolean } {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return { event, prevented: event.defaultPrevented }
  }

  beforeEach(() => {
    previousApi = window.api
    installAppKeyboardRouter(window)
    useAppStore.setState({
      activeView: 'terminal',
      activeTabType: 'terminal',
      editorFontZoomLevel: 0,
      nativeChatFontSize: 14,
      keybindings: {},
      settings: {
        ...(useAppStore.getState().settings ?? getDefaultSettings('/tmp')),
        terminalShortcutPolicy: 'orca-first'
      }
    })
  })

  afterEach(() => {
    while (unsubs.length > 0) {
      unsubs.pop()?.()
    }
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: previousApi
    })
    useAppStore.setState(useAppStore.getInitialState(), true)
    document.body.innerHTML = ''
  })

  it('handles UI, editor font, chat font, terminal fanout, custom chords, repeat, and terminal-first locally in a workspace window', () => {
    installWindowApi('workspace')
    registerZoomIpcBridge(unsubs)

    const terminalDirections: string[] = []
    unsubs.push(subscribeTerminalZoom((direction) => terminalDirections.push(direction)))

    // 1. UI zoom (app chrome focused) + repeat keydown
    expect(press(document.body, { key: '=', code: 'Equal', ...mod }).prevented).toBe(true)
    expect(press(document.body, { key: '=', code: 'Equal', repeat: true, ...mod }).prevented).toBe(
      true
    )
    expect(zoomLevel).toBe(1)
    expect(uiSet).toHaveBeenLastCalledWith({ uiZoomLevel: 1 })
    expect(press(document.body, { key: '-', code: 'Minus', ...mod }).prevented).toBe(true)
    expect(zoomLevel).toBe(0.5)
    expect(press(document.body, { key: '0', code: 'Digit0', ...mod }).prevented).toBe(true)
    expect(zoomLevel).toBe(0)

    // 2. Editor font zoom (editor focused)
    const editorEl = document.createElement('div')
    editorEl.className = 'monaco-editor'
    editorEl.tabIndex = 0
    document.body.appendChild(editorEl)
    editorEl.focus()
    expect(press(editorEl, { key: '=', code: 'Equal', ...mod }).prevented).toBe(true)
    expect(useAppStore.getState().editorFontZoomLevel).toBe(1)
    expect(uiSet).toHaveBeenLastCalledWith({ editorFontZoomLevel: 1 })

    // 3. Per-window chat font zoom (chat focused)
    const chatEl = document.createElement('div')
    chatEl.setAttribute('data-native-chat-root', '')
    chatEl.tabIndex = 0
    document.body.appendChild(chatEl)
    chatEl.focus()
    expect(press(chatEl, { key: '=', code: 'Equal', ...mod }).prevented).toBe(true)
    expect(useAppStore.getState().nativeChatFontSize).toBe(15)
    expect(uiSet).toHaveBeenLastCalledWith({ nativeChatFontSize: 15 })

    // 4. Terminal focus + terminal-first override yields conflicting Ctrl chord to terminal
    const termTextarea = document.createElement('textarea')
    termTextarea.className = 'xterm-helper-textarea'
    document.body.appendChild(termTextarea)
    termTextarea.focus()
    useAppStore.setState({
      keybindings: { 'zoom.in': ['Ctrl+E'] },
      settings: {
        ...useAppStore.getState().settings!,
        terminalShortcutPolicy: 'terminal-first'
      }
    })
    expect(press(termTextarea, { key: 'e', code: 'KeyE', ctrlKey: true }).prevented).toBe(false)
    // Non-terminal context still matches the custom Ctrl+E override
    document.body.focus()
    expect(press(document.body, { key: 'e', code: 'KeyE', ctrlKey: true }).prevented).toBe(true)
    expect(zoomLevel).toBe(0.5)

    // 5. Shortcut recorder carve-out yields zoom chords
    const recorder = document.createElement('input')
    recorder.setAttribute('data-shortcut-recorder-active', '')
    document.body.appendChild(recorder)
    recorder.focus()
    expect(press(recorder, { key: 'e', code: 'KeyE', ctrlKey: true }).prevented).toBe(false)

    // 6. Plain typing keys are never prevented
    expect(press(termTextarea, { key: 'a', code: 'KeyA' }).prevented).toBe(false)
    expect(terminalDirections).toEqual(['in', 'in', 'out', 'reset', 'in', 'in', 'in'])
  })

  it('does not attach the secondary keydown listener in the main window', () => {
    installWindowApi('main')
    registerZoomIpcBridge(unsubs)

    expect(press(document.body, { key: '=', code: 'Equal', ...mod }).prevented).toBe(false)
    expect(zoomLevel).toBe(0)
  })

  it('mirrors sandboxed iframe focus (chat visual and notebook output) for pop-out main-side zoom routing', () => {
    installWindowApi('workspace')
    registerZoomIpcBridge(unsubs)

    // Non-iframe blur does not enable main-side interception.
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    window.dispatchEvent(new Event('blur'))
    expect(setSandboxedFrameFocused).not.toHaveBeenCalled()

    // Sandboxed chat-visual iframe (sandbox="allow-scripts") enables main-side zoom routing on blur.
    const visualFrame = document.createElement('iframe')
    visualFrame.setAttribute('sandbox', 'allow-scripts')
    document.body.appendChild(visualFrame)
    visualFrame.focus()
    window.dispatchEvent(new Event('blur'))
    expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(true)

    // Returning focus to the window detaches it.
    window.dispatchEvent(new Event('focus'))
    expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(false)

    // Sandboxed notebook HTML output iframe (sandbox="") also enables main-side zoom routing.
    const notebookFrame = document.createElement('iframe')
    notebookFrame.setAttribute('sandbox', '')
    document.body.appendChild(notebookFrame)
    notebookFrame.focus()
    window.dispatchEvent(new Event('blur'))
    expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(true)

    // Moving focus back to an outer input detaches it.
    input.focus()
    expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(false)
  })
})
