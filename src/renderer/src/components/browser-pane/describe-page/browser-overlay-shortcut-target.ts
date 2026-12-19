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

/** Whether a pane in this shortcut scope should answer a chrome-focus chord. */
export function browserChromeShortcutOwnsEvent(
  chromeShortcutScope: BrowserChromeShortcutScope,
  event: Pick<Event, 'target'>,
  workspaceId: string
): boolean {
  return (
    // Why: the floating panel sits over the focused split, so its chords belong to its own browser.
    (chromeShortcutScope === 'focused' &&
      !isEventTargetInsideFloatingWorkspacePanel(event.target)) ||
    ((chromeShortcutScope === 'owned-target' || chromeShortcutScope === 'owned-target-focused') &&
      browserOverlayOwnsShortcutTarget(event.target, workspaceId))
  )
}
