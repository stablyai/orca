import { AlertCircle } from 'lucide-react'
import { RailPageNotice } from '@/components/rail-page/RailPage'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { recoveryActionLabel } from '../hosts/automation-host-status-descriptors'
import type { AutomationRunsDashboardFailure } from './automation-runs-dashboard-model'

export function AutomationRunsFailures({
  failures,
  loading,
  onRecover
}: {
  failures: readonly AutomationRunsDashboardFailure[]
  loading: boolean
  onRecover: (failure: AutomationRunsDashboardFailure) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (failures.length === 0) {
    return null
  }
  return (
    <RailPageNotice>
      <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
        <div className="flex items-start gap-2" role="status">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span>
            {t(
              'auto.components.automations.AutomationRunsDashboard.historyUnavailable',
              'Run history is unavailable for {{count}} automations. Counts include available history only.',
              {
                count: failures.length,
                defaultValue_one:
                  'Run history is unavailable for {{count}} automation. Counts include available history only.'
              }
            )}
          </span>
        </div>
        <ul className="scrollbar-sleek mt-2 max-h-36 space-y-2 overflow-auto">
          {failures.map((failure) => {
            const { row, notice } = failure
            return (
              <li key={row.key} className="flex items-start justify-between gap-2">
                <div className="min-w-0 break-words">
                  <span className="font-medium">{row.automation.name}</span>
                  {row.hostLabel ? (
                    <span className="text-muted-foreground">
                      {' · '}
                      {row.hostLabel}
                    </span>
                  ) : null}
                  <p className="text-muted-foreground">{notice.message}</p>
                </div>
                {notice.recovery ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={loading}
                    onClick={() => onRecover(failure)}
                  >
                    {recoveryActionLabel(notice.recovery, t)}
                  </Button>
                ) : null}
              </li>
            )
          })}
        </ul>
      </div>
    </RailPageNotice>
  )
}
