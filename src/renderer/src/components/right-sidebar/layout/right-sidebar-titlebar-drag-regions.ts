// Electron drag hit testing ignores z-index; leave the strip draggable and opt out only actual controls.
export const RIGHT_SIDEBAR_HEADER_NO_DRAG_CLASS_NAME = 'right-sidebar-header-no-drag'

export const RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_CLASS_NAME =
  'right-sidebar-activity-strip flex min-w-0 flex-1 items-center self-stretch overflow-hidden pl-2'
// Horizontal padding of each strip (pl-2, px-2), which its measured width includes.
export const RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING = 8
export const RIGHT_SIDEBAR_WINDOWS_TOP_ACTIVITY_STRIP_PADDING = 16

// With desktop window chrome this strip opens the panel card, so status dots ring the card's surface.
export const RIGHT_SIDEBAR_WINDOWS_TOP_ACTIVITY_STRIP_CLASS_NAME =
  'right-sidebar-activity-strip flex h-10 min-h-10 shrink-0 items-center border-b border-sidebar-border px-2 [--activity-bar-surface:var(--sidebar)]'
