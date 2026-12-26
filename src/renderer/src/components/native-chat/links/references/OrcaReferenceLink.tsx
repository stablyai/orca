import type { ReactNode } from 'react'
import { NativeChatLinkPeek } from '../previews/NativeChatLinkPeek'

/** A link to something in Orca: no address for a browser, so it opens by click or Enter. */
export function OrcaReferenceLink({
  card,
  onOpen,
  children
}: {
  card: ReactNode
  onOpen: () => void
  children: ReactNode
}): React.JSX.Element {
  return (
    <NativeChatLinkPeek href={undefined} card={card}>
      <a
        role="link"
        tabIndex={0}
        className="cursor-pointer"
        onClick={(event) => {
          event.stopPropagation()
          onOpen()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            onOpen()
          }
        }}
      >
        {children}
      </a>
    </NativeChatLinkPeek>
  )
}

/** The card of an agent, a bot or a bot item: its face, its name and kind, its state, and what it says. */
export function OrcaReferenceCard({
  icon,
  title,
  subtitle,
  state,
  stateLabel,
  detail,
  meta
}: {
  icon: ReactNode
  title: string
  subtitle: string
  state: ReactNode
  stateLabel: string | null
  detail?: string | null
  meta?: string | null
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
          <span className="min-w-0 truncate" title={subtitle}>
            {subtitle}
          </span>
        </span>
        {stateLabel ? (
          <span className="inline-flex h-4.5 shrink-0 items-center gap-1 rounded-full border border-border px-1.5 text-2xs font-medium text-foreground">
            <span aria-hidden className="inline-flex">
              {state}
            </span>
            {stateLabel}
          </span>
        ) : null}
      </div>
      <div className="line-clamp-2 text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
        {title}
      </div>
      {detail ? (
        <div className="line-clamp-3 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {detail}
        </div>
      ) : null}
      {meta ? <div className="text-xs text-muted-foreground">{meta}</div> : null}
    </div>
  )
}
