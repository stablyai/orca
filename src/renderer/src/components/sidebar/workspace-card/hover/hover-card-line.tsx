import React from 'react'
import { Check, Copy } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { MetadataActionIcon } from '../metadata/WorktreeCardMetadataControls'

export const HOVER_CARD_LINE = cn(
  'group/line relative -mx-1.5 flex min-w-0 gap-2 rounded-md px-1.5 py-1 text-left',
  'hover:bg-accent has-[[data-state=open]]:bg-accent'
)

/** Holds a line's buttons: drawn on hover or focus, in room that is always kept, so nothing moves. */
export function HoverCardLineAction({
  shown = false,
  children
}: {
  shown?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'relative -my-0.5 flex h-5 min-w-5 shrink-0 items-center text-muted-foreground transition-opacity',
        'group-hover/line:opacity-100 group-focus-within/line:opacity-100 has-[[data-state=open]]:opacity-100 not-can-hover:opacity-100',
        !shown && 'opacity-0'
      )}
    >
      {children}
    </span>
  )
}

/** The first column: every line's mark, on its first line of text. */
export function HoverCardGlyph({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <span className="flex h-4 w-3.5 shrink-0 items-center justify-center text-muted-foreground">
      {children}
    </span>
  )
}

export function HoverCardCopyIcon({
  value,
  copied,
  onCopy
}: {
  value: string
  copied: boolean
  onCopy: (event: React.MouseEvent<HTMLButtonElement>) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <HoverCardLineAction shown={copied}>
      <MetadataActionIcon
        label={t('auto.components.sidebar.WorktreeCardPorts.c8067a829a', 'Copy {{value0}}', {
          value0: value
        })}
        className="size-5"
        onClick={onCopy}
      >
        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      </MetadataActionIcon>
      <span role="status" className="sr-only">
        {copied &&
          t('auto.components.sidebar.WorktreeCardPorts.c89f290e25', 'Copied {{value0}}', {
            value0: value
          })}
      </span>
    </HoverCardLineAction>
  )
}
