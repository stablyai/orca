import type React from 'react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { QuiboSessionsReading } from './quibo-computer-sessions'

function noticeTitle({ state, computers }: QuiboSessionsReading, t: Translate): string {
  const values = { computer: computers.join(', ') }
  switch (state) {
    case 'connecting':
      return t('quibo.shell.agents.sessionsConnecting', 'Connecting to {{computer}}…', values)
    case 'reconnecting':
      return t('quibo.shell.agents.sessionsReconnecting', 'Reconnecting to {{computer}}…', values)
    case 'offline':
      return t('quibo.shell.couldNotReach', 'Could not reach {{computer}}', values)
    case 'unread':
      return t(
        'quibo.shell.agents.sessionsUnread',
        'Could not read the sessions on {{computer}}',
        values
      )
    case 'loading':
    case 'ready':
      return t(
        'quibo.shell.agents.sessionsLoading',
        'Loading the sessions on {{computer}}…',
        values
      )
  }
}

/** Why no session is listed yet, when that does not mean there are none. */
export function QuiboSessionsNotice({
  reading,
  onRetry
}: {
  reading: QuiboSessionsReading
  onRetry?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const failed = reading.state === 'offline' || reading.state === 'unread'
  return (
    <div
      role="status"
      data-testid="quibo-sessions-notice"
      data-state={reading.state}
      className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center"
    >
      {failed ? null : <LoadingSpinner className="size-4" />}
      <div className="text-sm font-medium text-foreground">{noticeTitle(reading, t)}</div>
      {failed ? (
        <>
          <div className="max-w-sm text-xs text-muted-foreground">
            {reading.state === 'offline'
              ? t('quibo.shell.agents.sessionsOfflineHint', 'Make sure Quibo is running there.')
              : t('quibo.shell.agents.sessionsUnreadHint', 'Terminals may still be running there.')}
          </div>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {t('quibo.shell.retry', 'Retry')}
          </Button>
        </>
      ) : null}
    </div>
  )
}
