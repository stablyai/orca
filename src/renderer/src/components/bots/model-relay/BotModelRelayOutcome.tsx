import { AlertTriangle, Check, Clock, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { RelayStatusKind } from './bot-model-relay-view'

function statusIcon(kind: RelayStatusKind): React.JSX.Element {
  if (kind === 'error') {
    return <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
  }
  if (kind === 'caution') {
    return <Clock aria-hidden className="size-3.5 shrink-0" />
  }
  if (kind === 'ok') {
    return <Check aria-hidden className="size-3.5 shrink-0" />
  }
  return <RotateCcw aria-hidden className="size-3.5 shrink-0" />
}

type Props = {
  halted: boolean
  status: { kind: RelayStatusKind; title: string | null; body: string }
  saving: boolean
  actionPending: boolean
  readOnly: boolean
  offline: boolean
  onRetry: () => void
}

export function BotModelRelayOutcome({
  halted,
  status,
  saving,
  actionPending,
  readOnly,
  offline,
  onRetry
}: Props): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      data-model-relay-status={status.kind}
      className={cn(
        'mt-1 flex items-start gap-2 rounded-md px-2 py-1.5 text-xs',
        status.kind === 'error' && 'border border-destructive/30 bg-destructive/10 text-foreground',
        status.kind === 'caution' &&
          'border border-status-warning-border bg-status-warning-background text-status-warning-text',
        status.kind === 'ok' &&
          'border border-status-success-border bg-status-success-background text-status-success',
        status.kind === 'muted' && 'text-muted-foreground'
      )}
    >
      {statusIcon(status.kind)}
      <div className="min-w-0 flex-1">
        {status.title ? <div className="font-medium">{status.title}</div> : null}
        <div>{status.body}</div>
        {halted && !readOnly && !offline ? (
          <div className="mt-1.5 flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-model-relay-retry="1"
              disabled={saving || actionPending}
              onClick={onRetry}
            >
              {t('bots.modelRelay.retryModel1', 'Retry Model 1')}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
