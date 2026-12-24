// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addAppKeyListener,
  installAppKeyboardRouter,
  removeAppKeyListener
} from '@/lib/keyboard/app-keyboard-router'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { DetectedDoubleTap } from '../../../../shared/keybindings/modifier-double-tap-detector'
import type { KeybindingOverrides } from '../../../../shared/keybindings/types'
import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { createKeyboardDoubleTapReader } from './keyboard-double-tap-reader'
import { createSecondaryWindowShortcutRouter } from './secondary-window-shortcut-routing'

const notify = vi.fn()
const laterOwner = vi.fn()
let detected: DetectedDoubleTap | null = null
let keybindings: KeybindingOverrides = {}
let pluginCommands: ActivePluginCommand[] = []
const route = createSecondaryWindowShortcutRouter(notify)
const routeKeyDown = (event: KeyboardEvent): void =>
  route(event, detected, {
    keybindings,
    terminalShortcutPolicy: 'orca-first',
    floatingWorkspaceShortcutsActive: false,
    pluginCommands
  })

function press(input: KeyboardEventInit, target: EventTarget = window): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...input })
  target.dispatchEvent(event)
  return event
}

function appendTarget(tag: string, className: string): HTMLElement {
  const element = document.body.appendChild(document.createElement(tag))
  element.className = className
  return element
}

const ctrl = (key: string, code: string, extra: KeyboardEventInit = {}): KeyboardEventInit => ({
  key,
  code,
  ctrlKey: true,
  ...extra
})

describe('secondary window shortcut routing', () => {
  beforeEach(() => {
    useAppStore.setState({
      activeModal: 'none',
      settings: getDefaultSettings('/fixture'),
      sidebarOpen: true
    })
    installAppKeyboardRouter()
    addAppKeyListener('keydown', routeKeyDown, { first: true })
    addAppKeyListener('keydown', laterOwner)
  })

  afterEach(() => {
    removeAppKeyListener('keydown', routeKeyDown)
    removeAppKeyListener('keydown', laterOwner)
    detected = null
    keybindings = {}
    pluginCommands = []
    notify.mockReset()
    laterOwner.mockReset()
    Reflect.deleteProperty(window, 'api')
    document.body.replaceChildren()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('runs main-intercepted shortcuts ahead of every other owner', () => {
    expect(press(ctrl('k', 'KeyK')).defaultPrevented).toBe(true)
    expect(useAppStore.getState().activeModal).toBe('worktree-palette')
    expect(press(ctrl('b', 'KeyB')).defaultPrevented).toBe(true)
    expect(useAppStore.getState().sidebarOpen).toBe(false)
    expect(laterOwner).not.toHaveBeenCalled()
  })

  it('leaves reload, plain typing and the held recent-tab switcher to the page', () => {
    for (const input of [
      ctrl('R', 'KeyR', { shiftKey: true }),
      { key: 'k', code: 'KeyK' },
      ctrl('Tab', 'Tab')
    ]) {
      expect(press(input).defaultPrevented).toBe(false)
    }
    expect(laterOwner).toHaveBeenCalledTimes(3)
    expect(useAppStore.getState().activeModal).toBe('none')
  })

  it("keeps the Markdown editor's bare bold and link chords", () => {
    const editor = appendTarget('div', 'rich-markdown-editor')
    expect(press(ctrl('k', 'KeyK'), editor).defaultPrevented).toBe(false)
    expect(press(ctrl('b', 'KeyB'), editor).defaultPrevented).toBe(false)
    expect(useAppStore.getState().activeModal).toBe('none')
    expect(useAppStore.getState().sidebarOpen).toBe(true)
  })

  it('routes a bound modifier double tap', () => {
    keybindings = { 'worktree.palette': ['DoubleTap+Shift'] }
    detected = { modifier: 'Shift' }
    expect(press({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }).defaultPrevented).toBe(true)
    expect(useAppStore.getState().activeModal).toBe('worktree-palette')
  })

  it('runs a global plugin command bound to a main-intercepted chord instead of the built-in', () => {
    const invokeCommand = vi.fn(async () => undefined)
    Object.assign(window, { api: { plugins: { invokeCommand } } })
    pluginCommands = [
      {
        pluginKey: 'local.sample',
        pluginName: 'Sample',
        id: 'go',
        title: 'Go',
        context: 'global',
        handler: { type: 'worker' },
        keybindings: [{ key: 'Mod+K', when: 'global' }]
      }
    ]
    expect(press(ctrl('k', 'KeyK')).defaultPrevented).toBe(true)
    expect(invokeCommand).toHaveBeenCalledWith({ pluginKey: 'local.sample', commandId: 'go' })
    expect(useAppStore.getState().activeModal).toBe('none')
  })

  it('swallows held index jumps and reports terminal capture like main', () => {
    expect(press(ctrl('1', 'Digit1', { repeat: true })).defaultPrevented).toBe(true)
    expect(laterOwner).not.toHaveBeenCalled()

    const terminal = appendTarget('textarea', 'xterm-helper-textarea')
    expect(press(ctrl('k', 'KeyK'), terminal).defaultPrevented).toBe(true)
    expect(notify).toHaveBeenCalledWith('worktree.palette', 'terminal', expect.anything())
  })
})

describe('keyboard double-tap reader', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('reads each keydown once so two owners share one gesture', () => {
    const reader = createKeyboardDoubleTapReader()
    const shift = { key: 'Shift', code: 'ShiftLeft' }
    reader.readKeyDown(new KeyboardEvent('keydown', { ...shift, shiftKey: true }))
    reader.readKeyUp(new KeyboardEvent('keyup', shift))
    const second = new KeyboardEvent('keydown', { ...shift, shiftKey: true })
    expect(reader.readKeyDown(second)).toEqual({ modifier: 'Shift' })
    expect(reader.readKeyDown(second)).toEqual({ modifier: 'Shift' })
  })
})
