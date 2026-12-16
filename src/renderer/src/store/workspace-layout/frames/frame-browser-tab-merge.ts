// How a frame's browser tab row lands on the window's own copy of it.

import { pendingBrowserTabRecord } from '@/runtime/workspace-layout/intents/layout-owner-pending-tab-facts'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { BROWSER_TAB_LAYOUT_FIELDS } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { sameJson } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'

/** Which profile a paired server's desktop-only tab runs in is this window's choice, not the frame's. */
const DESKTOP_CHOSEN_FIELDS: readonly string[] = ['sessionProfileId', 'sessionPartition']

const isDesktopOnly = (tab: BrowserWorkspace): boolean => tab.clientHost?.desktopOnly === true

/** A desktop-only tab this window is opening keeps the profile it was opened in. */
function withOpeningProfile(next: BrowserWorkspace): BrowserWorkspace {
  const opening = isDesktopOnly(next) ? pendingBrowserTabRecord(next.id) : undefined
  if (!opening) {
    return next
  }
  return {
    ...next,
    ...(opening.sessionProfileId !== undefined
      ? { sessionProfileId: opening.sessionProfileId }
      : {}),
    ...(opening.sessionPartition !== undefined
      ? { sessionPartition: opening.sessionPartition }
      : {})
  }
}

/**
 * Page state is this window's; main holds only the tab's own fields. For a desktop-only tab the
 * window already draws, its profile stays the window's too: main's frame names the one it last
 * saved (or none), and a redraw must not undo a switch made since.
 */
export function mergeFrameBrowserTab(
  existing: BrowserWorkspace | undefined,
  next: BrowserWorkspace
): BrowserWorkspace {
  if (!existing) {
    return withOpeningProfile(next)
  }
  const fields =
    isDesktopOnly(existing) && isDesktopOnly(next)
      ? BROWSER_TAB_LAYOUT_FIELDS.filter((field) => !DESKTOP_CHOSEN_FIELDS.includes(field))
      : BROWSER_TAB_LAYOUT_FIELDS
  return fields.every((field) => sameJson(existing[field], next[field]))
    ? existing
    : { ...existing, ...Object.fromEntries(fields.map((field) => [field, next[field]])) }
}
