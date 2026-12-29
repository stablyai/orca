import type React from 'react'
import { cn } from '@/lib/class-names'
import { BotAppBrandLogo } from '@/components/bots/apps/BotAppBrandLogo'
import type { ConnectorLinkSource } from '#shared/connectors/connector-links-contract'

/** One service's account, linked or not, with its button. */
export function LinkedAccountRow({
  source,
  title,
  note,
  inset = false,
  children
}: {
  source: ConnectorLinkSource
  title: string
  note: React.ReactNode
  /** In a narrow card with its own padding: the note wraps. */
  inset?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div data-settings-row="" className={cn('flex items-center gap-3', !inset && 'py-3')}>
      <BotAppBrandLogo app={{ id: source }} />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="truncate text-sm font-medium">{title}</p>
        <p
          className={cn(
            'text-xs text-muted-foreground',
            inset ? '[overflow-wrap:anywhere]' : 'truncate'
          )}
        >
          {note}
        </p>
      </div>
      {children}
    </div>
  )
}
