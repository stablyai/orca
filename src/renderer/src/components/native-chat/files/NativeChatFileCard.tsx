import type { MouseEvent, ReactNode } from 'react'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { cn } from '@/lib/class-names'

/** The card's single open target; its label starts the card's accessible name and its tooltip says where it goes. */
export type NativeChatFileCardAction = {
  label: string
  tooltip: string
  onOpen: (event: MouseEvent<HTMLButtonElement>) => void
}

/**
 * One file a chat message carries: a type badge, its name and a meta line; clicking opens it. `row` is the
 * dense turn-summary line; `card` is the two-line attachment card. Without an action it is inert.
 */
export function NativeChatFileCard({
  variant,
  path,
  name,
  detail,
  meta,
  action,
  actionTarget = 'row'
}: {
  variant: 'row' | 'card'
  path: string
  name: string
  /** The directory shown after the name in a row. */
  detail?: string
  meta: ReactNode
  action: NativeChatFileCardAction | null
  /** `label` keeps only the name and folder as the open target, leaving the row for its own click. */
  actionTarget?: 'row' | 'label'
}): React.JSX.Element {
  const row = variant === 'row'
  const icon = (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center bg-chat-code-surface',
        row ? 'size-5 rounded' : 'size-8 rounded-md'
      )}
    >
      <FileTypeIcon filePath={path} className={row ? 'size-3.5' : 'size-4'} />
    </span>
  )
  const label = row ? (
    <>
      {/* The directory gives way first, then the name; meta always stays whole. */}
      <span className="pointer-events-auto min-w-0 truncate font-mono text-chat-foreground">
        {name}
      </span>
      <span className="pointer-events-none min-w-0 flex-1 truncate text-right font-mono">
        <span className="pointer-events-auto">{detail}</span>
      </span>
    </>
  ) : (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-sm text-chat-foreground">{name}</span>
      <span className="truncate text-xs">{meta}</span>
    </span>
  )
  const rowMeta = row ? (
    <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">{meta}</span>
  ) : null
  const className = cn(
    'flex min-w-0 items-center text-left text-xs text-chat-foreground-faint',
    row
      ? 'h-6 flex-1 gap-2 rounded-md pl-1.5 pr-2'
      : // Never wider than its column, so a long name truncates instead of overflowing a narrow chat.
        'max-w-[min(18rem,100%)] gap-2.5 rounded-lg border border-chat-code-border px-2.5 py-2'
  )
  if (!action) {
    return (
      <div className={className} aria-disabled title={path}>
        {icon}
        {label}
        {rowMeta}
      </div>
    )
  }
  const actionLabel = <span className="sr-only">{`${action.label}: `}</span>
  if (row && actionTarget === 'label') {
    return (
      <div className={className}>
        {icon}
        <button
          type="button"
          className="pointer-events-none flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md text-left hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title={action.tooltip}
          onClick={(event) => {
            event.stopPropagation()
            action.onOpen(event)
          }}
        >
          {actionLabel}
          {label}
        </button>
        {rowMeta}
      </div>
    )
  }
  return (
    <button
      type="button"
      className={cn(
        className,
        'cursor-pointer hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      )}
      title={action.tooltip}
      onClick={action.onOpen}
    >
      {/* Named by its action plus what it shows (name, folder, counts, type), not by a raw path. */}
      {actionLabel}
      {icon}
      {label}
      {rowMeta}
    </button>
  )
}

/** The uppercased extension (`MD`, `HTML`), or `FILE` when there is none. */
export function nativeChatFileType(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : 'FILE'
}
