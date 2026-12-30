import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/class-names'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'

const inputVariants = cva('', {
  variants: {
    variant: {
      default: '',
      search: 'bg-background text-sm',
      name: 'h-9.5 font-medium not-focus:text-ellipsis',
      identity:
        'h-8 border-0 bg-transparent px-0 text-xl font-semibold shadow-none md:text-xl dark:bg-transparent',
      monogram:
        'size-24 rounded-[22%] border-0 bg-(--mark-bg-light) px-0 text-center text-4xl font-semibold text-(--mark-fg-light) shadow-none placeholder:text-current placeholder:opacity-30 md:text-4xl dark:bg-(--mark-bg-dark) dark:text-(--mark-fg-dark)',
      code: 'font-mono text-xs md:text-xs',
      // A path with a trailing submit button and a plain-language placeholder.
      path: 'h-8 pr-8.5 pl-2.5 font-mono text-xs placeholder:font-sans placeholder:text-[13px] md:text-xs dark:bg-transparent',
      // A large centered name with an underline, for a dialog whose first job is naming something.
      heading:
        'h-auto rounded-none border-0 border-b bg-transparent px-9 pt-1 pb-2 text-center text-2xl font-semibold shadow-none placeholder:font-medium hover:border-ring focus-visible:border-foreground focus-visible:ring-0 md:text-2xl dark:bg-transparent',
      // Framed search field inside the Settings sidebar.
      sidebarSearch: 'bg-background/60 text-[13px] not-focus:text-ellipsis md:text-[13px]'
    },
    surface: {
      default: '',
      background:
        'bg-background text-foreground placeholder:text-muted-foreground dark:bg-background',
      // A bare text run inside a field that draws its own fill, border and focus ring.
      embedded:
        'h-auto border-0 bg-transparent px-0 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent',
      // Text edited in place, such as a name: one line of the surrounding type, no box, so nothing moves.
      inline:
        'h-[1lh] rounded-none border-0 bg-transparent p-0 shadow-none focus-visible:ring-0 dark:bg-transparent',
      // Text drawn by a layer behind the field, such as a greyed fixed prefix: the field shows only its caret and selection.
      underlay: 'text-transparent caret-foreground'
    },
    density: {
      default: '',
      // pl/pr, not px: a later sheet re-emits px-2, which would beat the leading icon's pl-8.
      compact: 'h-7 border-border pr-2 pl-2 text-xs shadow-none md:text-xs',
      // Text that matches 30px list rows, for a field drawn among them.
      row: 'text-settings-detail md:text-settings-detail'
    },
    /** Room for an absolutely positioned icon at the start, such as a search glass. */
    inset: {
      default: '',
      leadingIcon: 'pl-8',
      // Aligns input text to the 48px sidebar label rail (12px gutter + 1px border + 35px padding).
      sidebarSearchIcon: 'pl-[35px]',
      wideLeadingIcon: 'pl-11.25'
    },
    // Reserves room for an icon button absolutely positioned inside the field's right edge.
    adornment: {
      none: '',
      trailing: 'pr-8',
      clearButton: 'pr-9',
      warningAndClear: 'pr-20',
      // Clears the widest default hint, Ctrl + F; longer text ends in an ellipsis before it.
      shortcut:
        'pr-19 not-focus:text-ellipsis group-focus-within/rail-search:pr-8 @max-[40rem]/rail-page:pr-8',
      shortcutStatic: 'pr-16'
    },
    focusFeedback: {
      default: '',
      border: 'focus-visible:border-ring/70 focus-visible:ring-0',
      quiet: 'focus-visible:border-border focus-visible:ring-0'
    }
  },
  compoundVariants: [{ density: 'compact', surface: 'default', className: 'bg-input/50' }],
  defaultVariants: {
    variant: 'default',
    surface: 'default',
    density: 'default',
    inset: 'default',
    adornment: 'none',
    focusFeedback: 'default'
  }
})

const Input = React.forwardRef<
  HTMLInputElement,
  React.ComponentProps<'input'> & VariantProps<typeof inputVariants>
>(
  (
    { className, type, variant, surface, density, inset, adornment, focusFeedback, ...props },
    ref
  ) => {
    return (
      <ImeInput
        ref={ref}
        type={type}
        data-slot="input"
        // Lay out typed RTL text right to left; code stays LTR.
        dir={variant === 'code' || variant === 'path' ? 'ltr' : 'auto'}
        className={cn(
          'h-9 w-full min-w-0 appearance-none rounded-md border border-input bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30',
          'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
          'aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40',
          inputVariants({
            variant,
            surface: surface ?? undefined,
            density,
            inset,
            adornment,
            focusFeedback
          }),
          className
        )}
        {...props}
      />
    )
  }
)

Input.displayName = 'Input'

export { Input }
