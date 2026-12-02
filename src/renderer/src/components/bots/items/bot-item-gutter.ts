// The item page's one 20px side gutter. A classic scrollbar's width comes off the right, so both
// edges sit 20px in from the pane (`100cqw` is the pane, `100%` the scroller's content box).
export const BOT_ITEM_GUTTER = 'pl-5 pr-[max(0px,calc(20px_-_(100cqw_-_100%)))]'

// The comment box's and arrows row's narrow tier, every class of it here so its one width (288px) stays
// together. Above it they sit on the gutter, their edges on the cards', padded 12px (border and padding
// 66px); the touch tool row (+, arrows and divider, mic, send) needs 221px, so under 288px they keep 12px
// sides and 8px padding.
export const BOT_ITEM_BOX_INSET = 'mx-5 @max-[288px]/item-pane:mx-3'
export const BOT_ITEM_BOX_PADDING = 'p-3 @max-[288px]/item-pane:p-2'
/** The box's border and padding, for the arrows row with no box. */
export const BOT_ITEM_BOX_PLAIN_PADDING =
  'px-[13px] pb-[13px] @max-[288px]/item-pane:px-[9px] @max-[288px]/item-pane:pb-[9px]'
/** Text with nothing above it, in the 8px padding: 2px lower, as far below the border as chat's composer text. */
export const BOT_ITEM_BOX_NARROW_LEAD = '@max-[288px]/item-pane:pt-0.5'
