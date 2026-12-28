import React from 'react'
import { cn } from '@/lib/class-names'
import './worktree-card-details.css'

type WorktreeCardDetailSectionProps = React.HTMLAttributes<HTMLElement>
type WorktreeCardDetailSectionContentProps = React.HTMLAttributes<HTMLDivElement>

export function WorktreeCardDetailSection({
  className,
  ...props
}: WorktreeCardDetailSectionProps): React.JSX.Element {
  return (
    <section data-worktree-detail-section="" className={cn('space-y-0.75', className)} {...props} />
  )
}

export function WorktreeCardDetailSectionContent({
  className,
  ...props
}: WorktreeCardDetailSectionContentProps): React.JSX.Element {
  return (
    // Center the guide under the icon slot and align the content with the heading.
    <div
      className={cn('ms-1.5 border-s border-border/70 ps-[calc(1rem-1px)]', className)}
      {...props}
    />
  )
}
