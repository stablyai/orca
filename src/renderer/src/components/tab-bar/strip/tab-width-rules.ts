// Shared overflow floor; keep min-w-[88px] below and tab-strip-window.ts stride in sync.
export const TAB_PILL_MIN_WIDTH_PX = 88

// Size pills to their content (capped at 220px by the child cap) with an 88px floor. Why grow from a zero basis:
// equal shares capped at content shrink the widest tabs first, so short titles keep their width while long ones truncate.
// Slot children must not set container-type: inline-size; its containment zeroes the max-content that max-w-max reads.
export const TAB_CONTAINER_WIDTH_CLASSES = 'flex-1 max-w-max min-w-[88px] [&>*]:max-w-[220px]'

// Compact pinned browser tabs size to their favicon and status controls instead of the 88px title floor.
export const TAB_PINNED_ICON_ONLY_WIDTH_PX = 30
export const TAB_PINNED_ICON_ONLY_CONTAINER_CLASSES = 'flex-none max-w-max'

// Reserve a stable editing width during inline rename without measuring or storing layout in React.
export const TAB_RENAME_WIDTH_CLASSES =
  'has-[[data-tab-rename-input]]:w-[220px] has-[[data-tab-rename-input]]:max-w-[220px] has-[[data-tab-rename-input]]:flex-none'

export const TAB_LABEL_WIDTH_CLASSES = 'tab-label min-w-0 flex-1 truncate'
