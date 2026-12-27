import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'

/** The project or the workspace a thread is in. */
export function ThreadPlace({ icon, name }: { icon?: ReactNode; name: string }): React.JSX.Element {
  return (
    <span aria-hidden className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
      {icon ? <span className="flex w-4 shrink-0 items-center justify-center">{icon}</span> : null}
      <span className="min-w-0 truncate">{name}</span>
    </span>
  )
}

/** A row's words, with its state at the top right and its agent under it. */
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
  /** Detailed rows only: a place on its own line over the title; the state moves up beside it. */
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
      <div className="@container/thread-title flex items-start gap-1.5">
        <div
          aria-hidden
          className={cn(
            'line-clamp-2 min-w-0 flex-1 text-[13px] leading-5 font-medium break-words text-foreground',
            titleClassName
          )}
        >
          {title}
        </div>
        {above ? null : <div className="flex max-w-1/2 shrink-0 text-xs">{corner}</div>}
      </div>
      {/* A review mark still waiting for its review stays laid out, but takes no line of its own. */}
      <div className="mt-0.5 flex h-4.5 items-center justify-end gap-1.5 text-xs text-muted-foreground not-has-[>*:not(:empty)]:mt-0 not-has-[>*:not(:empty)]:h-0">
        {below}
        {marks}
      </div>
    </>
  )
}
