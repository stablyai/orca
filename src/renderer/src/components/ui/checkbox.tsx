'use client'

import * as React from 'react'
import { CheckIcon, MinusIcon } from 'lucide-react'
import * as CheckboxPrimitive from 'radix-ui/checkbox'

import { cn } from '@/lib/class-names'

function Checkbox({
  className,
  checked,
  size = 'default',
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root> & {
  /** `sm`: 12px, for dense rows whose icon column is 12px wide. */
  size?: 'default' | 'sm'
}) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      data-size={size}
      checked={checked}
      className={cn(
        'peer size-4 shrink-0 rounded-[4px] data-[size=sm]:size-3 data-[size=sm]:rounded-[3px] border border-input bg-background shadow-xs outline-none transition-shadow focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-50 disabled:data-[state=unchecked]:bg-muted disabled:data-[state=unchecked]:opacity-100 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground dark:data-[state=unchecked]:border-muted-foreground/60',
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
