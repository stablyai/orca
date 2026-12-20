import type React from 'react'
import { cn } from '@/lib/class-names'
import {
  CONNECTED_APPS,
  type ConnectedAppStatus,
  type ConnectedAppStatuses
} from './context-sidebar-model'

const DOT_CLASS: Record<ConnectedAppStatus, string> = {
  connected: 'bg-foreground',
  attention: 'bg-destructive',
  disconnected: 'border border-muted-foreground bg-transparent'
}

const STATUS_LABEL: Record<ConnectedAppStatus, string> = {
  connected: 'connected',
  attention: 'needs attention',
  disconnected: 'not connected'
}

export function AppStatusDots({
  statuses
}: {
  statuses?: ConnectedAppStatuses
}): React.JSX.Element {
  return (
    <div
      data-slot="app-status-dots"
      className="flex shrink-0 items-center gap-3 border-t border-border px-3 py-2"
    >
      {CONNECTED_APPS.map((app) => {
        const status = statuses?.[app.id] ?? 'disconnected'
        return (
          <span
            key={app.id}
            className="flex items-center gap-1.5 text-2xs text-muted-foreground"
            title={`${app.label} ${STATUS_LABEL[status]}`}
          >
            <span aria-hidden className={cn('size-1.5 rounded-full', DOT_CLASS[status])} />
            {app.label}
            <span className="sr-only">{STATUS_LABEL[status]}</span>
          </span>
        )
      })}
    </div>
  )
}
