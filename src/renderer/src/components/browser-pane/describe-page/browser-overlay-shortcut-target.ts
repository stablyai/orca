import { isEventTargetInsideFloatingWorkspacePanel } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { isViewOnlyBotPageOpen } from '@/lib/view-only-bot-page'
import { useAppStore } from '@/store'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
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
  event: Event,
  workspaceId: string
): boolean {
  return (
    // Why: the floating panel sits over the focused split, so its chords belong to its own browser.
    (chromeShortcutScope === 'focused' &&
      !isEventTargetInsideFloatingWorkspacePanel(event.target) &&
      // The start page and a view-only bot's page cover the focused split without unmounting it.
      !selectStartPageShown(useAppStore.getState()) &&
      !isViewOnlyBotPageOpen() &&
      // A modal dialog over the pane owns its chords.
      !isModalBackdropShown()) ||
    ((chromeShortcutScope === 'owned-target' || chromeShortcutScope === 'owned-target-focused') &&
      browserOverlayOwnsShortcutTarget(event.target, workspaceId) &&
      !isModalBackdropShown())
  )
}
