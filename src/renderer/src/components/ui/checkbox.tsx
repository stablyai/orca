'use client'

import * as React from 'react'
import { CheckIcon, MinusIcon } from 'lucide-react'
import * as CheckboxPrimitive from 'radix-ui/checkbox'

import { cn } from '@/lib/class-names'

function Checkbox({
  className,
  checked,
  size = 'default',
  strongEdge = false,
  flat = false,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root> & {
  /** `sm`: 12px, for dense rows whose icon column is 12px wide. */
  size?: 'default' | 'sm'
  /** An empty box whose edge reaches 3:1 on a card, for choices where off must be plain to see. */
  strongEdge?: boolean
  flat?: boolean
}) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      data-size={size}
      checked={checked}
      className={cn(
        'peer size-4 shrink-0 rounded-[4px] data-[size=sm]:size-3 data-[size=sm]:rounded-[3px] border border-input bg-background shadow-xs outline-none transition-shadow focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground dark:data-[state=unchecked]:border-muted-foreground/60',
        strongEdge &&
          'data-[state=unchecked]:border-muted-foreground/75 dark:data-[state=unchecked]:border-muted-foreground/75',
        flat && 'shadow-none',
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="flex items-center justify-center text-current"
      >
        {checked === 'indeterminate' ? (
          <MinusIcon className={size === 'sm' ? 'size-2.5' : 'size-3.5'} />
        ) : (
          <CheckIcon className={size === 'sm' ? 'size-2.5' : 'size-3.5'} />
        )}
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
