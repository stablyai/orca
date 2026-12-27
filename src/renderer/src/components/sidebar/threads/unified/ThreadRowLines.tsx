import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'

/** The project or the workspace a thread is in. */
export function ThreadPlace({ icon, name }: { icon: ReactNode; name: string }): React.JSX.Element {
  return (
    <span aria-hidden className="flex min-w-0 flex-1 items-center gap-1.5">
      <span className="flex w-4 shrink-0 items-center justify-center">{icon}</span>
      <span className="min-w-0 truncate">{name}</span>
    </span>
  )
}

/** A row's words, with its state and its agent at the right edge. */
export function ThreadRowLines({
  detailed,
  title,
  titleClassName,
  above,
  below,
  marks,
  corner
}: {
  detailed: boolean
  title: string
  titleClassName?: string
  /** Detailed rows only: a place on its own line over the title, which then holds the state too. */
  above?: ReactNode
  /** Detailed rows only: a place on the line under the title. */
  below?: ReactNode
  marks: ReactNode
  corner: ReactNode
}): React.JSX.Element {
  if (!detailed) {
    return (
      <div className="flex h-6.5 items-center gap-1.5">
        <span
          aria-hidden
          className={cn(
            'min-w-0 flex-1 truncate text-[13px] leading-tight text-foreground',
            titleClassName
          )}
        >
          {title}
        </span>
        {marks}
        {corner}
      </div>
    )
  }
  return (
    <>
      {above ? (
        <div className="mb-1 flex h-5 items-center gap-1.5 text-xs text-muted-foreground">
          {above}
          {corner}
        </div>
      ) : null}
      <div className="flex items-end gap-1.5">
        <span
          aria-hidden
          className={cn(
            'line-clamp-2 min-w-0 flex-1 text-sm leading-5 font-medium break-words text-foreground',
            titleClassName
          )}
        >
          {title}
        </span>
        {above && !below ? marks : null}
      </div>
      {above && !below ? null : (
        <div
          className={cn(
            'flex items-center justify-end gap-1.5 text-xs text-muted-foreground',
            above ? 'mt-0.5 h-4.5' : 'mt-1 h-5'
          )}
        >
          {below}
          {above ? null : corner}
          {marks}
        </div>
      )}
    </>
  )
}
