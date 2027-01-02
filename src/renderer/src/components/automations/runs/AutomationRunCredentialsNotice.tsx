import { KeyRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function AutomationRunCredentialsNotice({
  errorText,
  hostLabel,
  onSignIn
}: {
  errorText: string | null | undefined
  hostLabel: string
  onSignIn?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      <span className="min-w-0 flex-1 wrap-anywhere">
        {errorText ??
          t(
            'auto.components.automations.runIdentity.needsCredentials',
            '{{host}} needs credentials to reconnect, so this run did not start.',
            { host: hostLabel }
          )}
      </span>
      {onSignIn ? (
        <Button type="button" variant="outline" size="xs" onClick={onSignIn}>
          <KeyRound className="size-3.5" />
          {t('auto.components.automations.runIdentity.signIn', 'Sign in to {{host}}', {
            host: hostLabel
          })}
        </Button>
      ) : null}
    </div>
  )
}
