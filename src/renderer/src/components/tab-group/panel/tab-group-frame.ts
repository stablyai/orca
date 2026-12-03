import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'

/** Main-window groups become framed cards only at 2+ groups; the floating panel keeps its own window chrome. */
export function isFramedTabGroupWorkspace(worktreeId: string, hasSplitGroups: boolean): boolean {
  return hasSplitGroups && !isFloatingWorkspaceId(worktreeId)
}

/** Overlay hosts sit outside the card's DOM, so they round their own bottom corners to its inner edge. */
export const FRAMED_GROUP_OVERLAY_CLASS = 'rounded-b-card-frame-inner'

/** A pane toolbar right under the tab strip takes the strip's tint (and its unfocused-group shade) so the two read as one header. */
export const STRIP_TINTED_TOOLBAR_CLASS =
  'border-b border-strip-border bg-tab-bar [[data-unfocused-split-group]_&]:bg-strip-bg-unfocused-group'

/** A filled field on that toolbar steps down with it, so it never matches the unfocused tint. */
export const STRIP_TOOLBAR_FIELD_CLASS =
  'bg-muted [[data-unfocused-split-group]_&]:bg-toolbar-field-unfocused-group'
