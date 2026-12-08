import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import * as TogglePrimitive from 'radix-ui/toggle'

import { cn } from '@/lib/class-names'

const toggleVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-[color,box-shadow] outline-none hover:bg-muted hover:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-[state=on]:bg-accent data-[state=on]:text-accent-foreground dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-transparent',
        outline:
          'border border-input bg-transparent shadow-xs hover:bg-accent hover:text-accent-foreground',
        // Why not bg-accent: on a light popover it is nearly the surface colour (STYLEGUIDE, list rows).
        // Why hover is text-only: a hover fill reads as a second selected segment.
        segmented:
          'bg-transparent text-muted-foreground transition-[color,background-color,box-shadow] hover:bg-transparent hover:text-foreground data-[state=on]:bg-foreground/12 data-[state=on]:text-foreground dark:data-[state=on]:bg-accent',
        // An outlined segmented toggle that stands alone; pressed trades its border for the fill.
        // data-pressed lets a menu trigger, whose data-state names open, show the same pressed fill.
        chip: 'border border-input bg-transparent text-muted-foreground transition-[color,background-color,box-shadow] hover:bg-foreground/6 hover:text-foreground data-[pressed=true]:border-transparent data-[pressed=true]:bg-foreground/12 data-[pressed=true]:text-foreground data-[state=on]:border-transparent data-[state=on]:bg-foreground/12 data-[state=on]:text-foreground dark:hover:bg-accent/50 dark:data-[pressed=true]:bg-accent dark:data-[state=on]:bg-accent',
        // `chip` whose pressed state reads as an active filter, like Slack's Unreads: crisp surface at rest, high-contrast ink pill when pressed.
        'chip-filter':
          'border border-border bg-background text-foreground shadow-xs transition-[color,background-color,border-color,box-shadow] hover:border-muted-foreground/35 hover:bg-accent hover:text-accent-foreground data-[state=on]:border-foreground data-[state=on]:bg-foreground data-[state=on]:text-background data-[state=on]:hover:border-foreground/90 data-[state=on]:hover:bg-foreground/90 dark:border-input dark:bg-input/30 dark:hover:bg-input/50 dark:data-[state=on]:border-foreground dark:data-[state=on]:bg-foreground dark:data-[state=on]:text-background'
      },
      size: {
        default: 'h-9 min-w-9 px-2',
        xs: 'h-6 min-w-6 px-2 text-xs',
        // A 24px toolbar chip for narrow sidebar bands; shrink-0 so a squeezed row never clips its label.
        'toolbar-compact': 'h-6 min-w-6 shrink-0 gap-1 rounded-md px-2 text-xs',
        'icon-toolbar-compact': 'size-6 shrink-0 rounded-md',
        sm: 'h-8 min-w-8 px-1.5',
        lg: 'h-10 min-w-10 px-2.5'
      }
    },
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
)

function Toggle({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof TogglePrimitive.Root> & VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive.Root
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Toggle, toggleVariants }
