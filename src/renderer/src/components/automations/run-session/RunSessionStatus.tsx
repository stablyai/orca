import type { AutomationRunSessionState } from '../../../../../shared/automations/history/automation-run-session'
import { runSessionTimerView } from '../../../../../shared/automations/history/automation-run-session'
import { cn } from '@/lib/class-names'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { formatRunSessionOutcome, formatRunSessionTimer } from './run-session-close-format'

/** "Idle 14h / 24h", "Waiting for you 2d / 5d", or why the session closed; nothing for older runs. */
export function RunSessionStatus({
  session,
  className
}: {
  session: AutomationRunSessionState | undefined
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const timed = session?.phase === 'idle' || session?.phase === 'waiting'
  const now = useNow(60_000, timed)
  const view = runSessionTimerView(session, now)
  const text = view
    ? formatRunSessionTimer(view, t, intlLocale)
    : formatRunSessionOutcome(session, t)
  if (!text) {
    return null
  }
  return (
    <div className={cn('truncate text-xs text-muted-foreground', className)} title={text}>
      {text}
    </div>
  )
}
