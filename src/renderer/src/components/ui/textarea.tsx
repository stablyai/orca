import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/class-names'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'

const textareaVariants = cva('', {
  variants: {
    variant: {
      default: '',
      code: 'font-mono',
      // One wrapping line that grows with its text; hidden, at the same size, under a skeleton while busy.
      line: 'block min-h-8 resize-none py-[5px] text-sm leading-5 [field-sizing:content] wrap-anywhere aria-busy:text-transparent aria-busy:disabled:opacity-100',
      cell: 'h-full min-h-0 resize-none rounded-none border-0 px-2 py-0 font-mono text-xs shadow-none md:text-xs focus-visible:ring-1 focus-visible:ring-inset',
      composite:
        'resize-none rounded-none border-0 p-0 font-mono text-xs leading-5 shadow-none md:text-xs focus-visible:ring-0 dark:bg-transparent',
      // Pull request text, at the 14px on 22px lines it is read in.
      reading:
        'block resize-y text-sm leading-[22px] read-only:cursor-not-allowed read-only:opacity-50'
    },
    // The text size, and for compact also the box, of an Input that gives way to it.
    density: {
      default: '',
      small: 'text-xs md:text-xs',
      compact: 'border-border bg-input/50 px-2 py-1.5 text-xs shadow-none md:text-xs'
    },
    // Reserves room for the scrollbar and an icon button absolutely positioned beside it.
    adornment: {
      none: '',
      trailing: 'pr-10'
    }
  },
  defaultVariants: { variant: 'default', density: 'default', adornment: 'none' }
})

const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<'textarea'> & VariantProps<typeof textareaVariants>
>(({ className, variant, density, adornment, ...props }, ref) => {
  return (
    <ImeTextarea
      ref={ref}
      data-slot="textarea"
      // Lay out typed RTL text right to left; code stays LTR.
      dir={variant === 'code' ? 'ltr' : 'auto'}
      // Textareas scroll without overflow classes, bypassing scrollbar lint; opt into the dark scrollbar explicitly.
      className={cn(
        'scrollbar-sleek min-h-16 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30',
        'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
        'aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40',
        textareaVariants({ variant, density, adornment }),
        className
      )}
      {...props}
    />
  )
})

Textarea.displayName = 'Textarea'

export { Textarea }
