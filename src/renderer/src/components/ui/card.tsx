import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/class-names'

const cardVariants = cva(
  'flex flex-col rounded-xl border border-border/50 bg-card text-card-foreground shadow-sm',
  {
    variants: {
      size: {
        default: 'gap-6 py-6',
        sm: 'gap-3 py-2.5 shadow-xs',
        list: 'gap-6 py-1',
        // Progress cards in the notification stack (app update, cloud move): content owns its padding.
        flush: 'gap-0 py-0',
        // A bottom-right notification card: content owns its padding; notice surface, edge and shadow.
        notice: 'gap-0 border-(--notice-border) bg-(--notice-surface) py-0 shadow-notice'
      }
    },
    defaultVariants: { size: 'default' }
  }
)

function Card({
  className,
  size,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof cardVariants>) {
  return (
    <div
      data-slot="card"
      data-size={size ?? 'default'}
      className={cn(cardVariants({ size }), className)}
      {...props}
    />
  )
}

function CardHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        '@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-2 px-6 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-6',
        className
      )}
      {...props}
    />
  )
}

function CardTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-title"
      className={cn('leading-none font-semibold', className)}
      {...props}
    />
  )
}

function CardDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-description"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-content" className={cn('px-6', className)} {...props} />
}

export { Card, CardHeader, CardTitle, CardDescription, CardContent }
