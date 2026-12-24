import { Lock } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { REMOTE_SERVER_PAIRING_FAILURE_COPY } from '../../../../shared/remote-runtime/pairing/remote-server-pairing-failure-copy'

/** This device's policy, fixed until Orca restarts. */
export function remoteAccessDisabled(): boolean {
  return window.api.orcaProfiles?.remoteAccessDisabled === true
}

export function RemoteAccessDisabledNotice(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/30 p-3 text-xs text-muted-foreground">
      <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <p>
        {t(
          'runtime.remoteServerPairingErrors.remoteAccessDisabled',
          REMOTE_SERVER_PAIRING_FAILURE_COPY.remoteAccessDisabled
        )}
      </p>
    </div>
  )
}
