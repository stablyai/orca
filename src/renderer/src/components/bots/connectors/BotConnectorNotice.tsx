import type React from 'react'
import { Button } from '@/components/ui/button'
import { AttentionDot } from '../needs-you/AttentionDot'
export function BotConnectorNotice({
  actionLabel,
  disabled,
  onAction,
  children
}: {
  actionLabel?: string
  disabled?: boolean
  onAction?: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="mb-3 flex items-start gap-2 rounded-[10px] border border-border bg-card px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
      <span className="mt-1.5 flex shrink-0">
        <AttentionDot />
      </span>
      <div className="min-w-0 flex-1">{children}</div>
      {actionLabel && onAction ? (
        <Button size="xs" variant="outline" disabled={disabled} onClick={onAction}>
          {actionLabel}
        </Button>
      ) : null}
    </div>
  )
}
