import { LoaderCircle, Unlink } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useIntegrationSubordinateRowClass } from '../presentation/integration-card-presentation'
import { BitbucketEnvHelp } from './bitbucket-card-note'

export function BitbucketConnectedAccountRow({
  account,
  credentialSummary,
  envManaged,
  disconnecting,
  onDisconnect
}: {
  account: string | null
  credentialSummary: string
  envManaged: boolean
  disconnecting: boolean
  /** Null when this credential cannot be removed from here. */
  onDisconnect: (() => void) | null
}): React.JSX.Element {
  const t = useTranslate()
  const rowClass = useIntegrationSubordinateRowClass('flex items-center gap-3')
  return (
    <div className={rowClass}>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">
          {account ??
            t(
              'auto.components.settings.bitbucket.integration.card.accountUnknown',
              'Bitbucket Cloud'
            )}
        </p>
        {credentialSummary ? (
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <span className="truncate">{credentialSummary}</span>
            {envManaged ? <BitbucketEnvHelp /> : null}
          </p>
        ) : null}
      </div>
      {onDisconnect ? (
        <button
          onClick={onDisconnect}
          disabled={disconnecting}
          aria-label={t(
            'auto.components.settings.bitbucket.integration.card.disconnect',
            'Disconnect Bitbucket'
          )}
          className="rounded-md p-1 text-muted-foreground/50 transition-colors hover:text-destructive"
        >
          {disconnecting ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <Unlink className="size-3.5" />
          )}
        </button>
      ) : null}
    </div>
  )
}
