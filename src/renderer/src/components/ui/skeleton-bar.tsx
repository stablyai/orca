import React from 'react'
import { cn } from '@/lib/class-names'

export function SkeletonBar({ className }: { className?: string }): React.JSX.Element {
  return <div className={cn('animate-pulse rounded bg-muted/60', className)} />
}
