import type { JSX, ReactNode } from 'react'
import { useMenuDensity } from '@/components/ui/menu-item'
import { cn } from '@/lib/class-names'

export function optionRowClass(icon: ReactNode, gap = false): string {
  return cn('flex flex-1 items-center justify-between', icon && 'min-w-0', (icon || gap) && 'gap-3')
}

/** An options-menu row's current choice, at the label's own size where the menu has room for it. */
export function OptionRowValue({
  children,
  truncate = false
}: {
  children: ReactNode
  truncate?: boolean
}): JSX.Element {
  const roomy = useMenuDensity(undefined) === 'comfortable'
  return (
    <span
      className={cn(
        'text-muted-foreground',
        (roomy || truncate) && 'min-w-0 truncate',
        roomy ? 'font-normal' : 'text-[11px] font-medium'
      )}
    >
      {children}
    </span>
  )
}
