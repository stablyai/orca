import { isEventTargetInsideFloatingWorkspacePanel } from '@/components/floating-terminal/workspace/floating-workspace-terminal-actions'
import type { BrowserChromeShortcutScope } from './browser-page-types'

export function browserOverlayOwnsShortcutTarget(
  target: EventTarget | null,
  overlayTabId: string
): boolean {
  if (!(target instanceof Element)) {
    return false
  }
  return (
    target.closest('[data-browser-overlay-tab-id]')?.getAttribute('data-browser-overlay-tab-id') ===
    overlayTabId
  )
}

function isEventTargetInsideWorktreeFloatingPanel(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-worktree-floating-panel]') !== null
}

/** Whether a pane in this shortcut scope should answer a chrome-focus chord. */
export function browserChromeShortcutOwnsEvent(
  chromeShortcutScope: BrowserChromeShortcutScope,
  event: Event,
  workspaceId: string
): boolean {
  return (
    // Why: both floating panels sit over the focused split, so their chords belong to their own browsers.
    (chromeShortcutScope === 'focused' &&
      !isEventTargetInsideFloatingWorkspacePanel(event.target) &&
      !isEventTargetInsideWorktreeFloatingPanel(event.target)) ||
    ((chromeShortcutScope === 'owned-target' || chromeShortcutScope === 'owned-target-focused') &&
      browserOverlayOwnsShortcutTarget(event.target, workspaceId))
  )
}
