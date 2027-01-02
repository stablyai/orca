import type { ShortcutDispatchInput } from '@/lib/app-commands/app-command-input'

/** Keeps the IME flags so a composing keydown never matches a shortcut by its physical key. */
export function shortcutDispatchInputFromKeyDown(
  e: KeyboardEvent & { workspaceReplayBlocked?: boolean }
): ShortcutDispatchInput {
  return {
    isComposing: e.isComposing,
    workspaceReplayBlocked: e.workspaceReplayBlocked,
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
