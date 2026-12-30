import { Trans } from 'react-i18next'
import { AgentCommandFailedDialog } from '@/components/agent-command-failure/AgentCommandFailedDialog'
import { Button } from '@/components/ui/button'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { getReleaseNotesUrlForVersion } from '#shared/updater/release-channel'
import type { AppUpdateFailure } from '../../maintenance/update-card/app-update-failure'

export function AppUpdateFailedDialog(props: {
  failure: AppUpdateFailure
  retryDisabled: boolean
  onRetry: () => void
  onClose: () => void
}): React.JSX.Element {
  const { failure, onClose, onRetry, retryDisabled } = props
  const t = useTranslate()
  const downloadManually = () => {
    openAppHttpLink(getReleaseNotesUrlForVersion(failure.version), { destination: 'system' })
  }
  return (
    <AgentCommandFailedDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('agentCliUpdate.failedTitle', "Couldn't update {{product}}", { product: 'Orca' })}
      description={
        failure.phase === 'download' ? (
          <Trans
            i18n={i18n}
            defaults={t(
              'statusBar.attention.downloadFailedDescription',
              "Orca couldn't download <strong>v{{version}}</strong>."
            )}
            values={{ version: failure.version }}
            components={{ strong: <span className="font-medium text-foreground" /> }}
          />
        ) : (
          t(
            'auto.components.UpdateCard.restartToInstallFailed',
            'Could not restart to install the update.'
          )
        )
      }
      error={failure.detail}
      showFooterClose={false}
      action={
        <>
          <Button type="button" variant="outline" size="sm" onClick={downloadManually}>
            {t('auto.components.UpdateCard.47126bcf57', 'Download Manually')}
          </Button>
          <Button type="button" size="sm" disabled={retryDisabled} onClick={onRetry}>
            {t('agentCliUpdate.tryAgain', 'Try again')}
          </Button>
        </>
      }
    />
  )
}
