/** Shared shell for the explorer's Files and Search query fields, so switching modes never restyles the row. */
export const EXPLORER_QUERY_FIELD_CLASS =
  'flex h-7 items-center gap-1.5 rounded-md border border-border bg-background pr-1 pl-2 transition-[border-color,box-shadow,background-color] hover:border-muted-foreground/35 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/40 dark:border-input/70 dark:bg-input/30 dark:hover:border-input dark:focus-within:border-ring'

export const EXPLORER_QUERY_INPUT_CLASS =
  'min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/75'
