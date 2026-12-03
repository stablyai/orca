// Shared pill width bounds; keep the Tailwind arbitrary width classes below in sync.
export const TAB_PILL_MIN_WIDTH_PX = 88
export const TAB_PILL_MAX_WIDTH_PX = 220
// Pinned Home holds a titled "Home" pill plus optional status (16px) and color (14px) dots above its 114px label-hide threshold.
export const PINNED_HOME_TAB_WIDTH_PX = 116

// Size pills to their content between min and max; cap intrinsic child widths so long titles shrink evenly on overflow.
export const TAB_CONTAINER_WIDTH_CLASSES =
  'w-max max-w-[220px] min-w-[88px] flex-initial [&>*]:max-w-[220px]'

// Reserve a stable editing width during inline rename without measuring or storing layout in React.
export const TAB_RENAME_WIDTH_CLASSES =
  'has-[[data-tab-rename-input]]:w-[220px] has-[[data-tab-rename-input]]:flex-none'

export const TAB_LABEL_WIDTH_CLASSES = 'tab-label min-w-0 flex-1 truncate'
