'use client'

import * as React from 'react'
import type { VariantProps } from 'class-variance-authority'
import * as ToggleGroupPrimitive from 'radix-ui/toggle-group'

import { cn } from '@/lib/class-names'
import { toggleVariants } from '@/components/ui/toggle'

type ToggleGroupVariantProps = Omit<VariantProps<typeof toggleVariants>, 'variant'> & {
  variant?:
    | VariantProps<typeof toggleVariants>['variant']
    | 'segmented-card'
    | 'segmented-pill'
    | 'underline'
    // One row of single-select filter chips; the caller scrolls it when it overflows.
    | 'filter-pill'
}

const ToggleGroupContext = React.createContext<
  ToggleGroupVariantProps & {
    spacing?: number
    density?: 'default' | 'compact'
  }
>({
  size: 'default',
  variant: 'default',
  spacing: 0
})

function ToggleGroup({
  className,
  variant,
  size,
  spacing = 0,
  density = 'default',
  children,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> &
  ToggleGroupVariantProps & {
    spacing?: number
    density?: 'default' | 'compact'
  }) {
  const contextValue = React.useMemo(
    () => ({ variant, size, spacing, density }),
    [variant, size, spacing, density]
  )

  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      data-variant={variant}
      data-size={size}
      data-spacing={spacing}
      style={{ '--gap': spacing } as React.CSSProperties}
      className={cn(
        'group/toggle-group flex w-fit items-center gap-[--spacing(var(--gap))] rounded-md data-[spacing=default]:data-[variant=outline]:shadow-xs',
        variant === 'segmented-card' && 'grid w-full grid-cols-2 rounded-md bg-muted p-0.5',
        variant === 'segmented-pill' && 'shrink-0 bg-foreground/7 p-0.5',
        // A rail page's view row: flush tabs sharing the toolbar's bottom hairline.
        variant === 'underline' && 'h-full shrink-0 items-stretch gap-4.5 rounded-none',
        // One joined strip of filter chips at its natural width.
        variant === 'filter-pill' &&
          'h-7 w-max flex-nowrap border border-sidebar-border bg-sidebar-accent/35 shadow-xs',
        className
      )}
      {...props}
    >
      <ToggleGroupContext.Provider value={contextValue}>{children}</ToggleGroupContext.Provider>
    </ToggleGroupPrimitive.Root>
  )
}

function ToggleGroupItem({
  className,
  children,
  variant,
  size,
  // Why: a wrapping tooltip trigger passes its own open/closed state, which would replace on/off.
  'data-state': _triggerState,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> &
  ToggleGroupVariantProps & { 'data-state'?: string }) {
  const context = React.useContext(ToggleGroupContext)
  const selectedVariant = context.variant || variant

  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      data-variant={selectedVariant}
      data-size={context.size || size}
      data-spacing={context.spacing}
      className={cn(
        toggleVariants({
          variant:
            selectedVariant === 'segmented-card' ||
            selectedVariant === 'segmented-pill' ||
            selectedVariant === 'underline' ||
            selectedVariant === 'filter-pill'
              ? 'default'
              : selectedVariant,
          size: context.size || size
        }),
        'w-auto min-w-0 shrink-0 px-3 focus:z-10 focus-visible:z-10',
        context.density === 'compact' ? 'data-[size=xs]:px-1' : 'data-[size=xs]:px-2',
        'data-[spacing=0]:rounded-none data-[spacing=0]:shadow-none data-[spacing=0]:first:rounded-l-md data-[spacing=0]:last:rounded-r-md data-[spacing=0]:data-[variant=outline]:border-l-0 data-[spacing=0]:data-[variant=outline]:first:border-l',
        // Why foreground-derived cues: themes often paint --card and --muted the same, hiding a card-only thumb.
        selectedVariant === 'segmented-card' &&
          'h-7 rounded-sm border-0 bg-transparent text-muted-foreground shadow-none hover:bg-card/70 hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-card-foreground data-[state=on]:shadow-xs data-[state=on]:inset-ring-1 data-[state=on]:inset-ring-foreground/12',
        // Compact pill for a block header: 20px segments, the same foreground-derived thumb.
        selectedVariant === 'segmented-pill' &&
          'h-5 rounded-sm border-0 bg-transparent px-2 text-xs font-normal text-muted-foreground shadow-none hover:bg-transparent hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-card-foreground data-[state=on]:inset-ring-1 data-[state=on]:inset-ring-foreground/12',
        selectedVariant === 'underline' && RAIL_UNDERLINE_ITEM_CLASS,
        // Filter chip: natural width, a hairline between neighbours but not beside the selected one.
        selectedVariant === 'filter-pill' &&
          'h-7 min-h-7 min-w-0 shrink-0 gap-1.5 border border-transparent bg-transparent px-2.5 text-2xs font-medium leading-none whitespace-nowrap text-foreground shadow-none [:not([data-state=on])+&:not([data-state=on])]:border-l-sidebar-border focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[state=on]:border-foreground/20 data-[state=on]:bg-foreground/10 data-[state=on]:text-foreground data-[state=on]:shadow-xs data-[state=on]:hover:bg-foreground/15 data-[state=on]:hover:text-foreground',
        className
      )}
      {...props}
    >
      {children}
    </ToggleGroupPrimitive.Item>
  )
}

/**
 * One underline view item: full band height, 2px bar on the band's bottom hairline when on. Exported so a page's
 * navigation row (buttons with aria-current) looks identical to a view row.
 */
const RAIL_UNDERLINE_ITEM_CLASS =
  "relative h-full gap-1.5 rounded-none border-0 bg-transparent px-0 text-xs font-medium text-muted-foreground shadow-none hover:bg-transparent hover:text-foreground focus-visible:ring-inset data-[state=on]:bg-transparent data-[state=on]:text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:rounded-t-sm after:bg-transparent after:content-[''] data-[state=on]:after:bg-foreground aria-[current=page]:text-foreground aria-[current=page]:after:bg-foreground"

export { ToggleGroup, ToggleGroupItem, RAIL_UNDERLINE_ITEM_CLASS }
