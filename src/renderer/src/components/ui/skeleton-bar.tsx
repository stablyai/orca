import React from 'react'
import { cn } from '@/lib/class-names'

/** `muted` reads on sidebar backgrounds, where the default tone is too faint. */
export function SkeletonBar({
  className,
  tone = 'default'
}: {
  className?: string
  tone?: 'default' | 'muted'
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'animate-pulse rounded',
        tone === 'muted' ? 'bg-muted' : 'bg-muted/60',
        className
      )}
    />
  )
}
