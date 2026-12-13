// One card on the Bots page: what a bot waits on the owner for, or one thing it has running. Its
// state leads (a dot and a word), then what it is, what it is doing, and where; a click anywhere on it
// opens it.
import { ArrowUpRight } from 'lucide-react'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { cn } from '@/lib/class-names'

/** Needs you; running now; or an item the bot tracks as in progress, which may have nothing running. */
export type BotViewCardTone = 'needs' | 'running' | 'progress'

export function BotViewCard({
  tone,
  label,
  title,
  detail,
  meta,
  aside,
  openLabel,
  onOpen,
  selected = false,
  children
}: {
  tone: BotViewCardTone
  /** The state's word: "Needs you", "Approval", "Running"… */
  label: string
  title: string
  detail?: string | null
  /** Where it runs or who runs it, at the foot. */
  meta?: React.ReactNode
  /** Right of the state, such as how long it has run. */
  aside?: React.ReactNode
  openLabel: string
  onOpen?: () => void
  /** Shown in the page's right panel. */
  selected?: boolean
  /** Extra controls under the detail, such as a worker's Stop; give them `relative` so they sit
   *  over the card's stretched button. */
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'group relative flex min-w-0 flex-col gap-1 rounded-xl border bg-card px-3 py-2.5 text-card-foreground shadow-xs',
        tone === 'needs' ? 'border-status-warning-text/45' : 'border-border',
        onOpen && 'transition-colors hover:bg-accent/50',
        selected && 'bg-accent/60 ring-2 ring-ring/50'
      )}
    >
      <div className="flex items-center gap-1.5 text-xs">
        {tone === 'needs' ? (
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-status-warning-text" />
        ) : tone === 'running' ? (
          <AgentWorkingSpinner size={9} />
        ) : (
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full border border-agent-working"
          />
        )}
        <span
          className={cn(
            'font-medium',
            tone === 'needs' ? 'text-status-warning-text' : 'text-agent-working'
          )}
        >
          {label}
        </span>
        <span className="ml-auto flex items-center gap-1.5 text-muted-foreground tabular-nums">
          {aside}
          {onOpen ? (
            <ArrowUpRight
              aria-hidden
              className="size-3.5 opacity-50 transition-opacity group-hover:opacity-100"
            />
          ) : null}
        </span>
      </div>
      {onOpen ? (
        // The title is the card's one button; its box stretches over the whole card.
        <button
          type="button"
          title={openLabel}
          aria-pressed={selected || undefined}
          onClick={onOpen}
          className="line-clamp-2 text-left text-[13px] leading-5 font-medium [overflow-wrap:anywhere] before:absolute before:inset-0 before:rounded-xl focus-visible:outline-none focus-visible:before:ring-2 focus-visible:before:ring-ring"
        >
          {title}
        </button>
      ) : (
        <p className="line-clamp-2 text-[13px] leading-5 font-medium [overflow-wrap:anywhere]">
          {title}
        </p>
      )}
      {detail ? (
        <p className="line-clamp-2 text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere]">
          {detail}
        </p>
      ) : null}
      {children}
      {meta ? (
        <div className="mt-1 flex min-w-0 items-center gap-2 border-t border-border/60 pt-1.5 text-2xs text-muted-foreground">
          {meta}
        </div>
      ) : null}
    </div>
  )
}

/** The cards under a bot, each joined to the line down from it, as a tree reads. */
export function BotViewTree({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <ul className="ml-5 flex flex-col pt-2">{children}</ul>
}

export function BotViewBranch({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <li
      className={cn(
        'relative pt-2 pl-5',
        // The line down from the bot, which stops at the last card's joint.
        'before:absolute before:top-0 before:left-0 before:h-full before:w-px before:bg-border last:before:h-7',
        // The joint into this card.
        'after:absolute after:top-7 after:left-0 after:h-px after:w-5 after:bg-border'
      )}
    >
      {children}
    </li>
  )
}
