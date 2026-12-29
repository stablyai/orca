// Shared overflow floor; keep min-w-[88px] below and tab-strip-window.ts stride in sync.
export const TAB_PILL_MIN_WIDTH_PX = 88

// Size pills to their content (capped at 220px by the child cap) with an 88px floor. Why grow from a zero basis:
// equal shares capped at content shrink the widest tabs first, so short titles keep their width while long ones truncate.
// Slot children must not set container-type: inline-size; its containment zeroes the max-content that max-w-max reads.
export const TAB_CONTAINER_WIDTH_CLASSES = 'flex-1 max-w-max min-w-[88px] [&>*]:max-w-[220px]'

// Reserve a stable editing width during inline rename without measuring or storing layout in React.
export const TAB_RENAME_WIDTH_CLASSES =
  'has-[[data-tab-rename-input]]:w-[220px] has-[[data-tab-rename-input]]:max-w-[220px] has-[[data-tab-rename-input]]:flex-none'

// A collapsed tab is as wide as its icon: a 16px icon area, px-2 and the 1px borders.
export const TAB_COLLAPSED_WIDTH_PX = 34
// A collapsed browser tab's speaker (size-4 ml-1) sits beside its icon.
export const TAB_COLLAPSED_AUDIO_WIDTH_PX = 20
export const TAB_COLLAPSED_WIDTH_CLASSES = 'flex-none'

export const TAB_LABEL_WIDTH_CLASSES = 'tab-label min-w-0 flex-1 truncate'
