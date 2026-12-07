// Shared overflow floor; keep min-w-[88px] below and tab-strip-window.ts stride in sync.
export const TAB_PILL_MIN_WIDTH_PX = 88

// Size pills to their content between 88px and 220px; cap intrinsic child widths so long titles shrink evenly on overflow.
export const TAB_CONTAINER_WIDTH_CLASSES =
  'w-max max-w-[220px] min-w-[88px] flex-initial [&>*]:max-w-[220px]'

// Reserve a stable editing width during inline rename without measuring or storing layout in React.
export const TAB_RENAME_WIDTH_CLASSES =
  'has-[[data-tab-rename-input]]:w-[220px] has-[[data-tab-rename-input]]:flex-none'

export const TAB_LABEL_WIDTH_CLASSES = 'tab-label min-w-0 flex-1 truncate'
