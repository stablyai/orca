/** Solid --popover so plugin themes tint every menu; blur let busy content muddy the rows. */
export const MENU_SURFACE_CLASS =
  'rounded-[12px] border border-menu-border bg-popover p-[6px] text-popover-foreground shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_rgba(0,0,0,0.08)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]'

export const TRANSLUCENT_MENU_SURFACE =
  'bg-popover/75 backdrop-blur-2xl reduce-effects:bg-popover forced-colors:bg-popover'

// Fade in place so the backdrop and the text over it stay aligned.
export const TRANSLUCENT_MENU_MOTION =
  'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:duration-200 data-[state=open]:ease-out data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-120 data-[state=closed]:ease-in data-[state=closed]:pointer-events-none motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none'
