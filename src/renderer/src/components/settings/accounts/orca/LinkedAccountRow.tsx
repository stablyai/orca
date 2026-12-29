import type React from 'react'
import { cn } from '@/lib/class-names'
import { BotAppBrandLogo } from '@/components/bots/apps/BotAppBrandLogo'
import type { ConnectorLinkSource } from '#shared/connectors/connector-links-contract'

/** One service's account, linked or not, with its button. */
export function LinkedAccountRow({
  source,
  title,
  note,
  children
}: {
  /** None in a narrow card under the service's own logo: no second one, no padding, and the note wraps. */
  source?: ConnectorLinkSource
  title: string
  note: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div data-settings-row="" className={cn('flex items-center gap-3', source && 'py-3')}>
      {source ? <BotAppBrandLogo app={{ id: source }} /> : null}
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="truncate text-sm font-medium">{title}</p>
        <p
          className={cn(
            'text-xs text-muted-foreground',
            source ? 'truncate' : '[overflow-wrap:anywhere]'
          )}
        >
          {note}
        </p>
      </div>
      {children}
    </div>
  )
}
