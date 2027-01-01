export const NATIVE_CHAT_JUMP_BACK_SHORTCUT = 'Alt+PageUp'

/** The chat's floating glass buttons. A hidden one leaves the row's flow, so the other stays centered. */
export const NATIVE_CHAT_FLOATING_BUTTON_CLASS =
  'pointer-events-auto flex h-8 items-center justify-center rounded-full border border-chat-composer-border bg-popover/80 text-popover-foreground shadow-sm data-[shown=true]:backdrop-blur-md motion-safe:[transition:opacity_150ms_var(--ease-out),translate_150ms_var(--ease-out),background-color_150ms_var(--ease-out),backdrop-filter_150ms_step-end] motion-safe:data-[shown=true]:[transition:opacity_150ms_var(--ease-out),translate_150ms_var(--ease-out),background-color_150ms_var(--ease-out),backdrop-filter_0ms] hover:bg-popover/95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/18 dark:bg-secondary/95 dark:hover:bg-accent [[data-worker-dock-cramped]_&]:invisible data-[shown=false]:pointer-events-none data-[shown=false]:translate-y-1 data-[shown=false]:opacity-0 data-[shown=false]:absolute'

/** Keeps focus where the reader was typing: a pointer press never moves it here. */
export function keepFocusOnPress(event: React.MouseEvent): void {
  event.preventDefault()
}
