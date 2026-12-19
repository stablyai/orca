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
import {
  DICTATION_HOLD_START_EVENT,
  readDictationHoldStartModifier
} from '@/components/dictation/dictation-control-events'
import { createKeyboardDoubleTapReader } from './keyboard-double-tap-reader'
import { createSecondaryWindowShortcutRouter } from './secondary-window-shortcut-routing'

const notify = vi.fn()
const laterOwner = vi.fn()
let detected: DetectedDoubleTap | null = null
let keybindings: KeybindingOverrides = {}
const route = createSecondaryWindowShortcutRouter(notify)
const routeKeyDown = (event: KeyboardEvent): void =>
  route(event, detected, {
    keybindings,
    terminalShortcutPolicy: 'orca-first',
    floatingWorkspaceShortcutsActive: false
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
    notify.mockReset()
    laterOwner.mockReset()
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

  it('swallows held index jumps and reports terminal capture like main', () => {
    expect(press(ctrl('1', 'Digit1', { repeat: true })).defaultPrevented).toBe(true)
    expect(laterOwner).not.toHaveBeenCalled()

    const terminal = appendTarget('textarea', 'xterm-helper-textarea')
    expect(press(ctrl('k', 'KeyK'), terminal).defaultPrevented).toBe(true)
    expect(notify).toHaveBeenCalledWith('worktree.palette', 'terminal', expect.anything())
  })

  it('dispatches dictation hold-start without preventDefault for double-tap bindings in Hold and Auto modes', () => {
    const holdStarts: string[] = []
    const onHoldStart = (event: Event): void => {
      const modifier = readDictationHoldStartModifier(event)
      if (modifier) {
        holdStarts.push(modifier)
      }
    }
    document.addEventListener(DICTATION_HOLD_START_EVENT, onHoldStart)
    try {
      const defaults = getDefaultSettings('/fixture')
      const baseVoice = defaults.voice
      if (!baseVoice) {
        throw new Error('Expected default voice settings')
      }
      keybindings = { 'voice.dictation': ['DoubleTap+Shift'] }
      detected = { modifier: 'Shift' }

      useAppStore.setState({
        settings: {
          ...defaults,
          voice: {
            ...baseVoice,
            enabled: true,
            dictationMode: 'hold',
            dictationHoldToRecord: false
          }
        }
      })
      const holdEvent = press({ key: 'Shift', code: 'ShiftLeft', shiftKey: true })
      expect(holdEvent.defaultPrevented).toBe(false)
      expect(laterOwner).not.toHaveBeenCalled()

      useAppStore.setState({
        settings: {
          ...defaults,
          voice: {
            ...baseVoice,
            enabled: true,
            dictationMode: 'toggle',
            dictationHoldToRecord: true
          }
        }
      })
      const autoEvent = press({ key: 'Shift', code: 'ShiftLeft', shiftKey: true })
      expect(autoEvent.defaultPrevented).toBe(false)
      expect(holdStarts).toEqual(['Shift', 'Shift'])
    } finally {
      document.removeEventListener(DICTATION_HOLD_START_EVENT, onHoldStart)
    }
  })

  it('does not treat a prevented primary shortcut followed by a bare modifier tap as a dictation double tap', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const holdStarts: string[] = []
    const onHoldStart = (event: Event): void => {
      const modifier = readDictationHoldStartModifier(event)
      if (modifier) {
        holdStarts.push(modifier)
      }
    }
    const reader = createKeyboardDoubleTapReader()
    const routeWithReader = (event: KeyboardEvent): void =>
      route(event, reader.readKeyDown(event), {
        keybindings: { 'voice.dictation': ['DoubleTap+Mod'] },
        terminalShortcutPolicy: 'orca-first',
        floatingWorkspaceShortcutsActive: false
      })
    const defaults = getDefaultSettings('/fixture')
    const baseVoice = defaults.voice
    if (!baseVoice) {
      throw new Error('Expected default voice settings')
    }
    useAppStore.setState({
      settings: {
        ...defaults,
        voice: {
          ...baseVoice,
          enabled: true,
          dictationMode: 'toggle',
          dictationHoldToRecord: true
        }
      }
    })
    removeAppKeyListener('keydown', routeKeyDown)
    addAppKeyListener('keydown', routeWithReader, { first: true })
    addAppKeyListener('keyup', reader.readKeyUp)
    document.addEventListener(DICTATION_HOLD_START_EVENT, onHoldStart)
    try {
      press({ key: 'Control', code: 'ControlLeft', ctrlKey: true })
      vi.advanceTimersByTime(20)
      expect(press(ctrl('1', 'Digit1')).defaultPrevented).toBe(true)
      vi.advanceTimersByTime(20)
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', code: 'ControlLeft' }))
      vi.advanceTimersByTime(80)
      press({ key: 'Control', code: 'ControlLeft', ctrlKey: true })
      expect(holdStarts).toEqual([])
    } finally {
      document.removeEventListener(DICTATION_HOLD_START_EVENT, onHoldStart)
      removeAppKeyListener('keydown', routeWithReader)
      removeAppKeyListener('keyup', reader.readKeyUp)
      vi.useRealTimers()
    }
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
