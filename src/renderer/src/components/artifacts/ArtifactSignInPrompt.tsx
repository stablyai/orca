import { useTranslate } from '@/i18n/use-translate'
import { OrcaSignInButton } from '../orca-profiles/OrcaSignInProgress'

export function ArtifactSignInPrompt({
  configured,
  reconnectRequired
}: {
  configured: boolean
  reconnectRequired: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0 space-y-0.5">
        <p className="text-xs font-medium">
          {t('auto.components.artifacts.ArtifactPublishButton.accountTitle', 'Orca account')}
        </p>
        <p className="text-[11px] leading-4 text-muted-foreground">
          {t(
            'auto.components.artifacts.ArtifactPublishButton.accountDescription',
            'Sign in to create and manage this link.'
          )}
        </p>
      </div>
      <OrcaSignInButton variant="outline" size="xs" disabled={!configured}>
        {reconnectRequired
          ? t('auto.components.artifacts.ArtifactPublishButton.signInAgain', 'Sign in again')
          : t('auto.components.artifacts.ArtifactPublishButton.signIn', 'Sign in')}
      </OrcaSignInButton>
    </div>
  )
}
