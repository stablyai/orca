import React from 'react'
import { cn } from '@/lib/class-names'

const SHAPES = { bar: 'rounded', circle: 'rounded-full', button: 'rounded-md' } as const

/** `muted` reads on sidebar backgrounds, where the default tone is too faint. `circle` holds an
 *  avatar's place and `button` a button's. */
export function SkeletonBar({
  className,
  tone = 'default',
  shape = 'bar'
}: {
  className?: string
  tone?: 'default' | 'muted'
  shape?: keyof typeof SHAPES
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'animate-pulse',
        SHAPES[shape],
        tone === 'muted' ? 'bg-muted' : 'bg-muted/60',
        className
      )}
    />
  )
}
