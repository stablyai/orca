import { useMemo, useSyncExternalStore } from 'react'
import { matchKeybindingDigitIndex } from '#shared/keybindings/matching'
import { DIGIT_INDEX_KEY_PATTERN } from '#shared/keybindings/definitions-support'
import { getEffectiveKeybindingsForAction } from '#shared/keybindings/effective'
import { formatKeybinding } from '#shared/keybindings/formatting'
import { parseKeybinding } from '#shared/keybindings/parser'
import type { KeybindingMatchOptions, KeybindingOverrides } from '#shared/keybindings/types'
import type { MainKeyInput } from '#shared/keybindings/main-key-input'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getShortcutPlatform } from './shortcut-platform'

export type IndexShortcutAction = 'workspace.selectByIndex' | 'tab.selectByIndex'
export type IndexShortcutHints = Readonly<Record<IndexShortcutAction, boolean>>

type HeldModifiers = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>

// Why a delay: a quick Cmd+C or Ctrl+click must not flash numbers over the sidebar and the tabs.
const SHOW_DELAY_MS = 400
const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift', 'OS'])
// A digit by its physical row position or its typed character (numpad), as the shared digit matcher accepts.
function isDigitKey({ code, key }: { code: string; key: string }): boolean {
  return /^Digit[1-9]$/.test(code) || /^[1-9]$/.test(key)
}
// Read directly: app-shell/chrome already imports lib/keyboard, so its helper would close a folder cycle.
function isPairedWebClientWindow(): boolean {
  return Reflect.get(globalThis, '__ORCA_WEB_CLIENT__') === true
}
const HIDDEN: IndexShortcutHints = { 'workspace.selectByIndex': false, 'tab.selectByIndex': false }

/** Which "select 1–9" shortcuts the held modifiers would fire with a digit, from the user's own bindings. */
export function heldIndexShortcutActions(
  held: HeldModifiers,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides | undefined,
  options: KeybindingMatchOptions = {}
): IndexShortcutHints {
  // Copied field by field: a KeyboardEvent's modifier flags are prototype getters that a spread drops.
  const input = {
    key: '1',
    code: 'Digit1',
    metaKey: held.metaKey,
    ctrlKey: held.ctrlKey,
    altKey: held.altKey,
    shiftKey: held.shiftKey
  }
  const fires = (action: IndexShortcutAction): boolean =>
    matchKeybindingDigitIndex(action, input, platform, keybindings, options) !== null
  const workspace = fires('workspace.selectByIndex')
  // A chord bound to both jumps workspaces, as main resolves it, so only that one is advertised.
  return {
    'workspace.selectByIndex': workspace,
    'tab.selectByIndex': !workspace && fires('tab.selectByIndex')
  }
}

const ACTIONS: readonly IndexShortcutAction[] = ['workspace.selectByIndex', 'tab.selectByIndex']
let shown: IndexShortcutHints = HIDDEN
// One timer per action: a shortcut whose modifiers become complete later still waits its own full hold.
const showTimers = new Map<IndexShortcutAction, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()
let unsubscribeMainKeyInput: (() => void) | null = null

function publish(next: IndexShortcutHints): void {
  if (ACTIONS.every((action) => next[action] === shown[action])) {
    return
  }
  shown = next
  for (const listener of listeners) {
    listener()
  }
}

function cancelShow(action: IndexShortcutAction): void {
  const timer = showTimers.get(action)
  if (timer !== undefined) {
    clearTimeout(timer)
    showTimers.delete(action)
  }
}

function hide(): void {
  for (const action of ACTIONS) {
    cancelShow(action)
  }
  publish(HIDDEN)
}

// Same context main matches the digit in, so terminal-first never advertises a jump a focused terminal keeps.
function heldNow(held: HeldModifiers): IndexShortcutHints {
  const { keybindings, settings } = useAppStore.getState()
  return heldIndexShortcutActions(held, getShortcutPlatform(), keybindings, {
    context: document.activeElement?.classList.contains('xterm-helper-textarea')
      ? 'terminal'
      : 'app',
    terminalShortcutPolicy: settings?.terminalShortcutPolicy
  })
}

function onModifiersChanged(event: KeyboardEvent): void {
  const held = heldNow(event)
  let next = shown
  for (const action of ACTIONS) {
    if (!held[action]) {
      cancelShow(action)
      next = { ...next, [action]: false }
    } else if (!next[action] && !showTimers.has(action)) {
      showTimers.set(
        action,
        setTimeout(() => {
          showTimers.delete(action)
          publish({ ...shown, [action]: true })
        }, SHOW_DELAY_MS)
      )
    }
  }
  publish(next)
}

function onKeyDown(event: KeyboardEvent): void {
  if (MODIFIER_KEYS.has(event.key)) {
    onModifiersChanged(event)
  } else if (!isDigitKey(event)) {
    // Why digits keep the hints: the user is stepping through numbers with the modifier still held.
    hide()
  }
}

function onKeyUp(event: KeyboardEvent): void {
  if (MODIFIER_KEYS.has(event.key)) {
    onModifiersChanged(event)
  }
}

/** Hides the hints whose modifiers are no longer held; never shows any. */
function releaseUnheld(held: HeldModifiers): void {
  if (!ACTIONS.some((action) => shown[action] || showTimers.has(action))) {
    return
  }
  const stillHeld = heldNow(held)
  let next = shown
  for (const action of ACTIONS) {
    if (!stillHeld[action]) {
      cancelShow(action)
      next = { ...next, [action]: false }
    }
  }
  publish(next)
}

// Why: keys main consumes never reach the page; a digit is a jump and keeps the hints, anything else cancels them.
function onMainKeyInput(input: MainKeyInput): void {
  if (input.type === 'modifierUp') {
    releaseUnheld(input.held)
  } else if (!isDigitKey(input)) {
    hide()
  }
}

function onVisibilityChange(): void {
  if (document.visibilityState !== 'visible') {
    hide()
  }
}

function attach(): void {
  // Capture: terminals and editors stop key events before they bubble to the window.
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('keyup', onKeyUp, true)
  window.addEventListener('pointerdown', hide, true)
  window.addEventListener('pointermove', releaseUnheld, true)
  // Why: main consumes Cmd/Ctrl+digit, and macOS can then withhold the modifier's keyup from the page.
  unsubscribeMainKeyInput = window.api?.ui?.onMainKeyInput?.(onMainKeyInput) ?? null
  window.addEventListener('blur', hide)
  document.addEventListener('visibilitychange', onVisibilityChange)
}

function detach(): void {
  window.removeEventListener('keydown', onKeyDown, true)
  window.removeEventListener('keyup', onKeyUp, true)
  window.removeEventListener('pointerdown', hide, true)
  window.removeEventListener('pointermove', releaseUnheld, true)
  unsubscribeMainKeyInput?.()
  unsubscribeMainKeyInput = null
  window.removeEventListener('blur', hide)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  hide()
}

function subscribe(listener: () => void): () => void {
  // The paired web client routes no digit jumps, so its hints would advertise keys that do nothing.
  if (isPairedWebClientWindow()) {
    return () => {}
  }
  if (listeners.size === 0) {
    attach()
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      detach()
    }
  }
}

/** The modifier labels of the first binding of `action` that a digit would fire, or null when none would. */
export function alwaysIndexShortcutPrefix(
  action: IndexShortcutAction,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides | undefined
): string[] | null {
  for (const binding of getEffectiveKeybindingsForAction(action, platform, keybindings)) {
    const parsed = parseKeybinding(binding)
    if (!parsed || parsed.doubleTapModifier || !DIGIT_INDEX_KEY_PATTERN.test(parsed.key)) {
      continue
    }
    const mac = platform === 'darwin'
    const held = {
      metaKey: parsed.meta || (parsed.mod && mac),
      ctrlKey: parsed.control || (parsed.mod && !mac),
      altKey: parsed.alt,
      shiftKey: parsed.shift
    }
    // Same check as holding the keys, so a chord the workspace jump shadows is not advertised on tabs.
    if (heldIndexShortcutActions(held, platform, keybindings)[action]) {
      return formatKeybinding(binding, platform).slice(0, -1)
    }
  }
  return null
}

const NO_PREFIX: readonly string[] = []

/** Keys shown before a row's digit: none while `action`'s modifiers are held, the full chord with "Always show", or null when hidden. */
export function useIndexShortcutHintPrefix(action: IndexShortcutAction): readonly string[] | null {
  const held = useSyncExternalStore(subscribe, () => shown[action])
  const always = useAppStoreKey(
    'settings',
    (settings) => settings?.alwaysShowIndexShortcutHints === true
  )
  const keybindings = useAppStoreKey('keybindings')
  const alwaysPrefix = useMemo(
    () =>
      always && !isPairedWebClientWindow()
        ? alwaysIndexShortcutPrefix(action, getShortcutPlatform(), keybindings)
        : null,
    [action, always, keybindings]
  )
  return alwaysPrefix ?? (held ? NO_PREFIX : null)
}
