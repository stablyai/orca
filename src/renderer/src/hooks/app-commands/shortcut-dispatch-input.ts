import type { ShortcutDispatchInput } from '../../lib/app-commands/app-command-handlers'

/** Keeps the IME flags so a composing keydown never matches a shortcut by its physical key. */
export function shortcutDispatchInputFromKeyDown(e: KeyboardEvent): ShortcutDispatchInput {
  return {
    isComposing: e.isComposing,
    keyCode: e.keyCode,
    altGraph: e.getModifierState('AltGraph'),
    key: e.key,
    code: e.code,
    altKey: e.altKey,
    metaKey: e.metaKey,
    ctrlKey: e.ctrlKey,
    shiftKey: e.shiftKey,
    target: e.target,
    defaultPrevented: e.defaultPrevented,
    preventDefault: () => e.preventDefault()
  }
}
