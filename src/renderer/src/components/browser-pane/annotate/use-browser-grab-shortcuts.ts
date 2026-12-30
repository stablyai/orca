import { useBrowserAnnotateKeys } from '../host-guest/input/use-browser-annotate-keys'
import { useEffect } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import { browserChromeShortcutOwnsEvent } from '../describe-page/browser-overlay-shortcut-target'
import type { BrowserChromeShortcutScope } from '../describe-page/browser-page-types'
import type { BrowserDomNavDirection } from '../../../../../shared/browser/element-grab/browser-dom-navigation'
import {
  isBrowserGrabActionKey,
  isBrowserGuestToolKey,
  type BrowserAnnotateToolKey,
  type GrabIntent
} from '../../../../../shared/browser/element-grab/browser-grab-types'
import { layoutLetterFromKeyEvent } from '../../../../../shared/keybindings/layout-letter'
import { isEditableKeyboardTarget } from '../host-guest/input/browser-keyboard'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import type { BrowserGuestToolsTransport } from './browser-guest-tools-transport'
import type { KeybindingOverrides } from '#shared/keybindings/types'

const ARROW_DIRECTIONS = new Map<string, BrowserDomNavDirection>([
  ['ArrowUp', 'up'],
  ['ArrowDown', 'down'],
  ['ArrowLeft', 'left'],
  ['ArrowRight', 'right']
])
const ARROW_OWNER_SELECTOR =
  '[role="slider"], [role="menu"], [data-slot="dropdown-menu-content"], [data-slot="popover-content"], [data-slot="browser-annotation-tray"], [data-slot="dialog-content"]'

function targetIsInside(e: KeyboardEvent, selector: string): boolean {
  return (
    e.target !== null &&
    typeof e.target === 'object' &&
    'closest' in e.target &&
    Boolean((e.target as { closest: (selector: string) => unknown }).closest(selector))
  )
}

function grabIntentFor(
  e: KeyboardEvent,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides
): GrabIntent | null {
  if (keybindingMatchesAction('browser.grabElement', e, platform, keybindings)) {
    return 'copy'
  }
  return keybindingMatchesAction('browser.annotateElement', e, platform, keybindings)
    ? 'annotate'
    : null
}

function isCutChord(e: KeyboardEvent, isMac: boolean): boolean {
  const primaryMod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
  return primaryMod && !e.altKey && !e.shiftKey && !e.repeat && layoutLetterFromKeyEvent(e) === 'x'
}

/** Null when the focused control needs the key itself; the palette needs only left and right. */
function elementNavigationDirection(e: KeyboardEvent): BrowserDomNavDirection | null {
  const direction = ARROW_DIRECTIONS.get(e.key)
  if (
    !direction ||
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    e.shiftKey ||
    e.getModifierState?.('AltGraph') ||
    targetIsInside(e, ARROW_OWNER_SELECTOR)
  ) {
    return null
  }
  const sideways = direction === 'left' || direction === 'right'
  return sideways && targetIsInside(e, '[data-browser-annotate-palette]') ? null : direction
}

/** The grab/annotate chords and the C/S picks, for any surface that hosts the element picker. */
export function useBrowserGrabShortcuts({
  enabled = true,
  transport,
  browserTabId,
  workspaceId,
  chromeShortcutScope,
  markupIsActive,
  toolsDisabled = false,
  startGrabIntent,
  handleGrabActionShortcut,
  hasSelectedElements = false,
  onCopySelection,
  onCutSelection,
  onNavigateSelection,
  grabIsInteractive,
  palette
}: {
  enabled?: boolean
  transport: Pick<BrowserGuestToolsTransport, 'onGrabModeToggle' | 'onGrabActionShortcut'>
  browserTabId: string
  workspaceId: string
  chromeShortcutScope: BrowserChromeShortcutScope
  markupIsActive: boolean
  toolsDisabled?: boolean
  startGrabIntent: (intent: GrabIntent) => void
  handleGrabActionShortcut: (key: 'c' | 's') => void
  hasSelectedElements?: boolean
  onCopySelection?: () => boolean
  onCutSelection?: () => boolean
  onNavigateSelection?: (direction: BrowserDomNavDirection) => void
  grabIsInteractive: boolean
  palette?: { isActive: boolean; active: boolean; onToolKey: (key: BrowserAnnotateToolKey) => void }
}): void {
  const keybindings = useAppStoreKey('keybindings')

  // Why: Cmd+C is repurposed as the grab-mode gesture; native text copy in the guest is handled by Chromium and never reaches here.
  useEffect(() => {
    if (!enabled || chromeShortcutScope === 'inactive') {
      return
    }
    const shortcutPlatform = getShortcutPlatform()
    const handleKeyDown = (e: KeyboardEvent): void => {
      // Why: don't intercept in editable targets so native Cmd+C still copies in inputs/contentEditable.
      if (isEditableKeyboardTarget(e.target)) {
        return
      }
      const intent = grabIntentFor(e, shortcutPlatform, keybindings)
      if (
        intent === null ||
        // A pane already acted on the key, e.g. a streamed page forwarding Cmd+C as a remote copy.
        e.defaultPrevented ||
        // Why: startGrabIntent toggles, so a held chord would flicker the picker on and off.
        e.repeat ||
        // Why: don't start the in-guest picker behind an open markup overlay (matches the disabled toolbar buttons).
        markupIsActive ||
        (toolsDisabled && !grabIsInteractive) ||
        !browserChromeShortcutOwnsEvent(chromeShortcutScope, e, workspaceId) ||
        // Why: a live selection means copy; selecting in the floating panel or a sidebar keeps scope.
        (intent === 'copy' && window.getSelection()?.isCollapsed === false)
      ) {
        return
      }
      e.preventDefault()
      if (intent === 'copy' && grabIsInteractive && hasSelectedElements && onCopySelection?.()) {
        return
      }
      startGrabIntent(intent)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    chromeShortcutScope,
    enabled,
    grabIsInteractive,
    hasSelectedElements,
    keybindings,
    markupIsActive,
    onCopySelection,
    startGrabIntent,
    toolsDisabled,
    workspaceId
  ])

  // Cmd/Ctrl+X cuts active multi-selected elements; arrows navigate DOM hierarchy off editable targets.
  useEffect(() => {
    if (!enabled || !grabIsInteractive || chromeShortcutScope === 'inactive') {
      return
    }
    const isMac = getShortcutPlatform() === 'darwin'
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        isEditableKeyboardTarget(e.target) ||
        // Another split's or the floating panel's picker owns its own arrows and cut.
        !browserChromeShortcutOwnsEvent(chromeShortcutScope, e, workspaceId)
      ) {
        return
      }
      if (
        isCutChord(e, isMac) &&
        hasSelectedElements &&
        window.getSelection()?.isCollapsed !== false
      ) {
        if (onCutSelection?.()) {
          e.preventDefault()
          e.stopPropagation()
        }
        return
      }
      const direction = elementNavigationDirection(e)
      if (!onNavigateSelection || !direction) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      // Why: held arrow autorepeats would flood the serial remote browser input queue ahead of page input.
      if (e.repeat) {
        return
      }
      onNavigateSelection(direction)
    }
    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [
    chromeShortcutScope,
    enabled,
    grabIsInteractive,
    hasSelectedElements,
    onCutSelection,
    onNavigateSelection,
    workspaceId
  ])

  // Why: a focused guest keeps its key events; main forwards the grab/annotate chords back with their intent.
  useEffect(() => {
    if (!enabled) {
      return
    }
    return transport.onGrabModeToggle((tabId, intent) => {
      // Why: a guest can hold keyboard focus under the markup overlay, whose toolbar disables both tools.
      if (tabId === browserTabId && !markupIsActive && (!toolsDisabled || grabIsInteractive)) {
        if (intent === 'copy' && grabIsInteractive && hasSelectedElements && onCopySelection?.()) {
          return
        }
        startGrabIntent(intent)
      }
    })
  }, [
    browserTabId,
    enabled,
    grabIsInteractive,
    hasSelectedElements,
    markupIsActive,
    onCopySelection,
    startGrabIntent,
    toolsDisabled,
    transport
  ])

  useEffect(() => {
    if (!enabled || !grabIsInteractive || palette) {
      return
    }
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (isEditableKeyboardTarget(e.target)) {
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) {
        return
      }
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.shiftKey ||
        e.getModifierState?.('AltGraph') ||
        !browserChromeShortcutOwnsEvent(chromeShortcutScope, e, workspaceId)
      ) {
        return
      }
      const key = layoutLetterFromKeyEvent(e)
      if (key !== 'c' && key !== 's') {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      handleGrabActionShortcut(key as 'c' | 's')
    }
    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [
    enabled,
    grabIsInteractive,
    handleGrabActionShortcut,
    palette,
    chromeShortcutScope,
    workspaceId
  ])

  useEffect(() => {
    if (!enabled || !grabIsInteractive || palette) {
      return
    }
    return transport.onGrabActionShortcut(({ browserPageId, key }) => {
      if (browserPageId !== browserTabId) {
        return
      }
      if (key === 'cut') {
        onCutSelection?.()
        return
      }
      if (isBrowserGuestToolKey(key) && isBrowserGrabActionKey(key)) {
        handleGrabActionShortcut(key)
      }
    })
  }, [
    browserTabId,
    enabled,
    grabIsInteractive,
    handleGrabActionShortcut,
    onCutSelection,
    transport,
    palette
  ])
  useBrowserAnnotateKeys({
    browserTabId,
    isActive: enabled && palette?.isActive === true,
    grabIsInteractive,
    markupIsActive,
    annotateToolOn: palette?.active ?? false,
    handleAnnotateToolKey: palette?.onToolKey ?? ignoreToolKey,
    handleGrabActionShortcut,
    onCutSelection,
    transport
  })
}

function ignoreToolKey(): void {}
