import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import { textInputOwnsComposition } from '../../../../../shared/keybindings/text-input-shortcut-policy'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'

export function isActivityFilterFocusShortcut(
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

export function shouldIgnoreActivityFilterFocusShortcutTarget(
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
  event,
  input,
  keybindings,
  platform,
  terminalPortalTargets
}: {
  activeElement: Element | null
  event: Pick<
    KeyboardEvent,
    | 'altKey'
    | 'code'
    | 'ctrlKey'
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
  if (shouldIgnoreActivityFilterFocusShortcutTarget(activeElement, terminalPortalTargets)) {
    return false
  }
  if (!isActivityFilterFocusShortcut(event, platform, keybindings)) {
    return false
  }
  if (!input) {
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
