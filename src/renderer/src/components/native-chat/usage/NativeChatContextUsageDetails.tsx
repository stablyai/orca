import { Progress } from '@/components/ui/progress'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  contextUsageRingReadout,
  formatContextTokenCount,
  keyContextUsageRows,
  type NativeChatContextUsageSummary
} from '../../../../../shared/native-chat/native-chat-context-usage-summary'

export function nativeChatContextUsageLabel(
  usage: NativeChatContextUsageSummary,
  t: Translate
): string {
  const { used, window } = contextUsageRingReadout(usage)
  return t(
    'components.native-chat.contextUsage.label',
    'Context {{used}} of {{window}} tokens, {{percent}}% used',
    { used, window, percent: String(usage.percentage) }
  )
}

/** Deferred rows sit outside the window, so they show tokens rather than a share of it. */
function ContextUsageRowList({
  rows,
  className
}: {
  rows: ReturnType<typeof keyContextUsageRows>
  className: string
}): React.JSX.Element {
  return (
    <ul className={cn('space-y-1 text-xs', className)}>
      {rows.map(({ key, row }) => (
        <li key={key} className="flex items-baseline justify-between gap-3">
          <span
            className={cn(
              'min-w-0 truncate',
              row.deferred ? 'text-muted-foreground' : 'text-foreground'
            )}
          >
            {row.name}
          </span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {row.deferred ? formatContextTokenCount(row.tokens) : `${row.percentage}%`}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Used of window, a bar, and the provider's breakdown: the ring's card and the session menu's section. */
export function NativeChatContextUsageDetails({
  usage,
  title,
  className
}: {
  usage: NativeChatContextUsageSummary
  /** Replaces the plain "Context" heading. */
  title?: string
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { filled, used, window } = contextUsageRingReadout(usage)
  const rows = keyContextUsageRows(usage.rows)
  const counted = rows.filter(({ row }) => !row.deferred)
  const deferred = rows.filter(({ row }) => row.deferred)
  return (
    <div className={className}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium text-foreground">
          {title ?? t('components.native-chat.contextUsage.title', 'Context')}
        </span>
        <span className="tabular-nums text-muted-foreground">
          {used}/{window}
        </span>
      </div>
      <Progress
        value={filled}
        aria-label={nativeChatContextUsageLabel(usage, t)}
        className="mt-2 h-1.5"
      />
      {counted.length > 0 ? <ContextUsageRowList rows={counted} className="mt-3" /> : null}
      {deferred.length > 0 ? (
        <div className="mt-3 border-t border-border pt-3">
          <p className="text-2xs text-muted-foreground">
            {t(
              'components.native-chat.contextUsage.deferredNote',
              'Loaded on demand. Not counted in the used total.'
            )}
          </p>
          <ContextUsageRowList rows={deferred} className="mt-2" />
        </div>
      ) : null}
      {usage.estimated ? (
        <p className="mt-3 text-2xs text-muted-foreground">
          {t('components.native-chat.contextUsage.estimated', 'Estimated from the last response.')}
        </p>
      ) : null}
    </div>
  )
}
