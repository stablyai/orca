import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'

/** The project or the workspace a thread is in. */
export function ThreadPlace({
  icon,
  name,
  elsewhere
}: {
  icon?: ReactNode
  name: string
  elsewhere?: string | null
}): React.JSX.Element {
  return (
    <span aria-hidden className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
      {icon ? <span className="flex w-4 shrink-0 items-center justify-center">{icon}</span> : null}
      {name ? <span className="min-w-0 truncate">{name}</span> : null}
      {/* The workspace's own name gives way first. */}
      {elsewhere ? (
        <span className={cn('truncate', name && 'max-w-2/3 shrink-0')}>
          {name ? `· ${elsewhere}` : elsewhere}
        </span>
      ) : null}
    </span>
  )
}

const META_ROW_TONE_CLASS_NAME =
  'text-muted-foreground dark:text-muted-foreground/82 transition-colors duration-150 ease-out motion-reduce:transition-none can-hover:group-hover/compact-agent-row:text-[color-mix(in_srgb,var(--foreground)_55%,var(--muted-foreground))] group-has-[:focus-visible]/compact-agent-row:text-[color-mix(in_srgb,var(--foreground)_55%,var(--muted-foreground))] group-data-[worktree-card-active=primary]/compact-agent-row:text-[color-mix(in_srgb,var(--foreground)_55%,var(--muted-foreground))] group-data-[thread-row-lit]/compact-agent-row:text-[color-mix(in_srgb,var(--foreground)_55%,var(--muted-foreground))] group-data-[state=open]/thread-hover:text-[color-mix(in_srgb,var(--foreground)_55%,var(--muted-foreground))]'

/** A row's words, with its state at the top right and its agent at the bottom right. */
export function ThreadRowLines({
  title,
  titleClassName,
  above,
  below,
  marks,
  corner,
  extra
}: {
  title: ReactNode
  titleClassName?: string
  /** A place on its own line over the title; the state moves up beside it. */
  above?: ReactNode
  /** A place on the line under the title. */
  below?: ReactNode
  marks: ReactNode
  corner: ReactNode
  /** Optional interactive status pill rendered below the meta line (e.g. waiting subagents). */
  extra?: ReactNode
}): React.JSX.Element {
  const marksBesideTitle = !!above && !below
  return (
    <>
      {above ? (
        <div className={cn('mb-1 flex h-5 items-center gap-1.5 text-xs', META_ROW_TONE_CLASS_NAME)}>
          {above}
          {corner}
        </div>
      ) : null}
      <div className="@container/thread-title flex items-start gap-1.5">
        <div
          aria-hidden
          className={cn(
            'line-clamp-2 min-w-0 flex-1 text-[13px] leading-5 font-medium break-words text-foreground transition-colors duration-150 ease-out motion-reduce:transition-none',
            titleClassName
          )}
        >
          {title}
        </div>
        {above ? null : <div className="flex max-w-1/2 shrink-0 text-xs">{corner}</div>}
        {marksBesideTitle ? (
          <div
            className={cn(
              'flex h-5 shrink-0 items-center gap-1.5 self-end text-xs not-has-[>*:not(:empty)]:-ml-1.5',
              META_ROW_TONE_CLASS_NAME
            )}
          >
            {marks}
          </div>
        ) : null}
      </div>
      {/* A review mark still waiting for its review stays laid out, but takes no line of its own. */}
      {marksBesideTitle ? null : (
        <div
          className={cn(
            'mt-0.5 flex h-4.5 items-center justify-end gap-1.5 text-xs not-has-[>*:not(:empty)]:mt-0 not-has-[>*:not(:empty)]:h-0',
            META_ROW_TONE_CLASS_NAME
          )}
        >
          {below}
          {marks}
        </div>
      )}
      {extra ? <div className="mt-1 flex items-center">{extra}</div> : null}
    </>
  )
}
