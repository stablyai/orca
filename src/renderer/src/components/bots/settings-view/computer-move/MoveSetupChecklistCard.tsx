// Post-move and preview setup checklist rendered inside Bot Settings › Computer.
import { AlertTriangle, CheckCircle2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { BotMigrationSetupChecklist } from '../../../../../../shared/bots/bot-migration'

export function MoveSetupChecklistCard({
  checklist,
  title,
  subtitle,
  onDismiss,
  dismissing
}: {
  checklist: BotMigrationSetupChecklist
  title: string
  subtitle?: string
  onDismiss?: () => void
  dismissing?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col gap-2.5 rounded-[10px] border border-border/70 bg-foreground/[0.03] p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-foreground">{title}</p>
          {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p> : null}
        </div>
        {onDismiss ? (
          <Button type="button" variant="ghost" size="sm" disabled={dismissing} onClick={onDismiss}>
            {t('bots.move.dismissChecklist', 'Dismiss')}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        {checklist.items.map((item) => (
          <div
            key={`${item.kind}-${item.title}`}
            className="flex items-start gap-2 rounded-md bg-background/60 px-2.5 py-2 text-xs"
          >
            {item.required ? (
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-status-warning" />
            ) : (
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium text-foreground">{item.title}</span>
                {item.required ? (
                  <span className="rounded border border-status-warning-border bg-status-warning-background px-1.5 py-0.5 text-[10px] font-medium text-status-warning-text">
                    {t('bots.move.required', 'Required')}
                  </span>
                ) : null}
              </div>
              <p className="mt-0.5 leading-relaxed text-muted-foreground">{item.detail}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
