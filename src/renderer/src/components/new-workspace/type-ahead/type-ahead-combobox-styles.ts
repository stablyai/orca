/** Keep Project and Run on type-ahead styling in sync. */

/** Input-shaped shell without being an `<Input>` — the field wraps a bare input. */
export const COMBOBOX_FIELD_SHELL =
  'flex h-9 w-full min-w-0 items-center gap-2 rounded-md border border-input bg-transparent px-2.5 shadow-xs transition-[color,box-shadow] focus-within:border-focus-ring focus-within:ring-1 focus-within:ring-focus-ring dark:bg-input/30'

/** Opaque unfaded popovers prevent the composer form showing through mid-animation as a double flash. */
export const COMBOBOX_POPOVER_SURFACE =
  'bg-[var(--popover)] data-[state=closed]:fade-out-100 data-[state=open]:fade-in-100 dark:bg-[var(--popover)]'

/** Matches the agent model picker's 36px row height (10 + 16 + 10). */
export const COMBOBOX_MENU_ROW =
  'flex cursor-default items-center gap-2 rounded-md px-2.5 py-2.5 text-[13px] leading-4 font-normal select-none'

/** Advanced section pickers (Nest under, Checkout): title + subtitle lines of a 40px row. */
export const PICKER_ROW_TITLE_CLASS = 'truncate text-[13px] leading-4'
export const PICKER_ROW_SUBTITLE_CLASS =
  'mt-0.5 truncate text-[11px] leading-[14px] text-muted-foreground'
