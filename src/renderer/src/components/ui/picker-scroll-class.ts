/** Put in a `@container` that extends 20px past the content: the scrollbar sits in that gutter. */
export const PICKER_SCROLL_CLASS =
  'scrollbar-sleek overflow-y-auto pb-6 [mask-image:linear-gradient(to_bottom,#000_calc(100%-1.5rem),transparent)]'

/** Sized from the container, so classic and overlay scrollbars leave the columns in place. */
export const PICKER_CONTENT_CLASS = 'w-[calc(100cqw-1.25rem)]'
