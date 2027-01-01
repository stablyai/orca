import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { textInputOwnsComposition } from '#shared/keybindings/text-input-shortcut-policy'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import {
  hasVisibleOverlay,
  OVERLAY_LAYER_SELECTOR
} from '@/lib/overlay-interaction/visible-overlay'

const NON_ACTIVITY_FOCUS_SELECTOR = [
  OVERLAY_LAYER_SELECTOR,
  '[role="dialog"]',
  '[data-right-sidebar-open]',
  '[data-native-chat-root]',
  '[data-native-chat-rail-panel]',
  '[data-browser-page-pane-id]',
  '[data-browser-overlay-tab-id]',
  '[data-terminal-tab-id]',
  '.monaco-editor'
].join(', ')

function isEditableField(element: Element): boolean {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  )
}

function isNonActivityFocusTarget(
  target: Element | null,
  input: Pick<HTMLInputElement, 'focus' | 'select'> | null
): boolean {
  if (!target) {
    return false
  }
  // Why: hidden workspace panes behind Activity can keep focus; terminalPortalTargets above separates Activity terminals.
  if (target.closest('[data-terminal-workbench-container][inert]')) {
    return false
  }
  if (target.closest(NON_ACTIVITY_FOCUS_SELECTOR)) {
    return true
  }
  return !Object.is(target, input) && isEditableField(target)
}

function isActivityFilterFocusShortcut(
  event: Pick<
    KeyboardEvent,
    'altKey' | 'code' | 'ctrlKey' | 'isComposing' | 'key' | 'metaKey' | 'shiftKey'
  >,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides | undefined
): boolean {
  return (
    !textInputOwnsComposition(event) &&
    keybindingMatchesAction('page.search', event, platform, keybindings)
  )
}

function shouldIgnoreActivityFilterFocusShortcutTarget(
  target: Element | null,
  terminalPortalTargets: (HTMLElement | null)[]
): boolean {
  if (!target) {
    return false
  }
  // Only Activity-portaled terminals retain terminal Find; hidden workspace terminals stay mounted too.
  return terminalPortalTargets.some((portalTarget) => portalTarget?.contains(target) ?? false)
}

export function handleActivityFilterFocusShortcut({
  activeElement,
  activeModal,
  event,
  input,
  keybindings,
  platform,
  terminalPortalTargets
}: {
  activeElement: Element | null
  activeModal: string
  event: Pick<
    KeyboardEvent,
    | 'altKey'
    | 'code'
    | 'ctrlKey'
    | 'defaultPrevented'
    | 'isComposing'
    | 'key'
    | 'metaKey'
    | 'preventDefault'
    | 'shiftKey'
    | 'stopImmediatePropagation'
    | 'stopPropagation'
  >
  input: Pick<HTMLInputElement, 'focus' | 'select'> | null
  keybindings: KeybindingOverrides | undefined
  platform: NodeJS.Platform
  terminalPortalTargets: (HTMLElement | null)[]
}): boolean {
  if (event.defaultPrevented) {
    return false
  }
  if (!isActivityFilterFocusShortcut(event, platform, keybindings)) {
    return false
  }
  // Scan overlays only after the chord matches so ordinary typing stays O(1).
  if (activeModal !== 'none' || hasVisibleOverlay()) {
    return false
  }
  if (shouldIgnoreActivityFilterFocusShortcutTarget(activeElement, terminalPortalTargets)) {
    return false
  }
  if (!input || isNonActivityFocusTarget(activeElement, input)) {
    return false
  }
  event.preventDefault()
  // Stop Find before hidden focused xterms can forward it to a local/SSH PTY.
  event.stopPropagation()
  event.stopImmediatePropagation()
  input.focus()
  input.select()
  return true
}
