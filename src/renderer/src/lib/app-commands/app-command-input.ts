import type { KeybindingContext, PhysicalModifierToken } from '../../../../shared/keybindings/types'

// Share dispatch between KeyboardEvent and synthetic double-tap input.
export type ShortcutDispatchInput = {
  isComposing?: boolean
  keyCode?: number
  altGraph?: boolean
  key?: string
  code?: string
  altKey?: boolean
  metaKey?: boolean
  ctrlKey?: boolean
  shiftKey?: boolean
  doubleTapModifier?: PhysicalModifierToken
  workspaceReplayBlocked?: boolean
  target: EventTarget | null
  defaultPrevented: boolean
  preventDefault: () => void
}

export function getKeybindingContext(target: EventTarget | null): KeybindingContext {
  return target instanceof HTMLElement && target.classList.contains('xterm-helper-textarea')
    ? 'terminal'
    : 'app'
}
