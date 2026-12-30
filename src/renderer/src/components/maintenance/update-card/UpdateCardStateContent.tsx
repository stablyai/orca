import { useState } from 'react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import type {
  ChangelogData,
  DelayedUpdate,
  LinuxPackageInstallRecovery,
  UpdateStatus
} from '../../../../../shared/updater/update-status-types'
import { isDelayedUpdatePending } from '../../../../../shared/updater/update-delay'
import { getReleaseNotesUrlForVersion } from '../../../../../shared/updater/release-channel'
import { UpdateErrorCardContent, type UpdateErrorCardModel } from './UpdateErrorCardContent'
import { LinuxPackageInstallRecoveryCard } from './LinuxPackageInstallRecoveryCard'
import { formatUpdateDelayDate } from '../../settings/updates/update-delay-copy'
import { Button } from '../../ui/button'
import { AppUpdateProgressBar } from './AppUpdateProgress'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { UpdateCheckFeedback } from './UpdateCheckFeedback'
import { UpdateAvailableContent } from './UpdateAvailableCardContent'
import { UpdateReadyContent } from './UpdateDownloadCardContent'
import { ReleaseNotesLink, UpdateOfferCardContent } from './UpdateOfferCardContent'
import { updateOfferTitle } from './update-card-visibility'
import { RequiredUpdateRestartContent } from './RequiredUpdateRestartContent'

function DelayedUpdateFeedback({
  delayedUpdate
}: {
  delayedUpdate: DelayedUpdate
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [checkedAt] = useState(Date.now)
  const { version, availableAt } = delayedUpdate
  const text = isDelayedUpdatePending(delayedUpdate, checkedAt)
    ? t('settings.about.status.heldUntil', '{{version}} on hold until {{date}}', {
        version,
        date: formatUpdateDelayDate(Date.parse(availableAt), intlLocale)
      })
    : t('settings.about.status.available', '{{version}} available', { version })
  return <UpdateCheckFeedback icon="check" text={text} wrap />
}

function ManagedOffer(
  props: Pick<
    React.ComponentProps<typeof UpdateAvailableContent>,
    'version' | 'releaseUrl' | 'changelog' | 'onUpdate' | 'onClose'
  >
): React.JSX.Element {
  const prefersReducedMotion = usePrefersReducedMotion()
  const [mediaFailed, setMediaFailed] = useState(false)
  const [mediaLoaded, setMediaLoaded] = useState(false)
  return (
    <UpdateAvailableContent
      {...props}
      externallyManaged
      prefersReducedMotion={prefersReducedMotion}
      mediaFailed={mediaFailed}
      mediaLoaded={mediaLoaded}
      onMediaError={() => setMediaFailed(true)}
      onMediaLoad={() => setMediaLoaded(true)}
    />
  )
}

export function UpdateCardStateContent({
  status,
  changelog,
  errorCard,
  linuxPackageRecovery,
  isLocalBuild,
  localCliBusy,
  onUpdate,
  onInstallRetry,
  onReadyRestart,
  onClose
}: {
  status: UpdateStatus
  changelog: ChangelogData | null
  errorCard: UpdateErrorCardModel | null
  linuxPackageRecovery: {
    recovery: LinuxPackageInstallRecovery
    diagnostic: string
  } | null
  isLocalBuild: boolean
  localCliBusy: boolean
  onUpdate: () => void
  onInstallRetry: () => void
  onReadyRestart: () => void
  onClose: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (status.state === 'checking') {
    return (
      <UpdateCheckFeedback
        icon="spinner"
        text={t('auto.components.UpdateCard.ba5ffc949c', 'Checking for updates...')}
      />
    )
  }
  if (status.state === 'not-available') {
    const { unsupportedSystemUpdate: unsupported, delayedUpdate } = status
    if (delayedUpdate && !unsupported) {
      return <DelayedUpdateFeedback delayedUpdate={delayedUpdate} />
    }
    return (
      <UpdateCheckFeedback
        icon="check"
        text={
          unsupported
            ? t(
                'macosUpdateRequirement.settingsStatus',
                'Orca {{version}} requires macOS {{macos}} or later. This is the latest version for this Mac.',
                { version: unsupported.version, macos: unsupported.minimumMacosVersion }
              )
            : t('auto.components.UpdateCard.ea2a41adbe', "You're on the latest version.")
        }
        wrap={Boolean(unsupported)}
      />
    )
  }
  if (linuxPackageRecovery) {
    return (
      <LinuxPackageInstallRecoveryCard
        key={`${linuxPackageRecovery.recovery.packageType}:${linuxPackageRecovery.recovery.version}:${linuxPackageRecovery.recovery.reason}`}
        recovery={linuxPackageRecovery.recovery}
        diagnostic={linuxPackageRecovery.diagnostic}
        releaseUrl={
          isLocalBuild
            ? undefined
            : getReleaseNotesUrlForVersion(linuxPackageRecovery.recovery.version)
        }
        onClose={onClose}
      />
    )
  }
  if (errorCard) {
    return <UpdateErrorCardContent {...errorCard} onClose={onClose} />
  }
  const releaseUrl =
    isLocalBuild || !('version' in status) || !status.version
      ? undefined
      : (changelog?.release.releaseNotesUrl ??
        ('releaseUrl' in status ? status.releaseUrl : undefined) ??
        getReleaseNotesUrlForVersion(status.version))
  const releaseLink = releaseUrl ? <ReleaseNotesLink url={releaseUrl} /> : null
  if (status.state === 'downloaded') {
    if (status.teamRestart && !status.installing) {
      return (
        <RequiredUpdateRestartContent
          version={status.version}
          restart={status.teamRestart}
          requiredByOrca={status.requiredByOrca}
          onRestart={onInstallRetry}
        />
      )
    }
    return (
      <UpdateReadyContent
        status={status}
        releaseUrl={releaseUrl}
        localCliBusy={localCliBusy}
        onRestart={onReadyRestart}
        onClose={status.requiredByTeam ? undefined : onClose}
      />
    )
  }
  if (status.state === 'downloading') {
    return (
      <UpdateOfferCardContent
        title={t('auto.components.UpdateCard.aria.statusDownloading', 'Downloading update')}
        version={status.version}
        link={releaseLink}
        onClose={onClose}
      >
        <AppUpdateProgressBar />
      </UpdateOfferCardContent>
    )
  }
  if (status.state !== 'available') {
    return null
  }
  if (status.externallyManaged) {
    return (
      <ManagedOffer
        key={status.version}
        version={status.version}
        releaseUrl={releaseUrl}
        changelog={changelog}
        onUpdate={onUpdate}
        onClose={onClose}
      />
    )
  }
  return (
    <UpdateOfferCardContent
      title={updateOfferTitle(false, t)}
      version={status.version}
      link={releaseLink}
      onClose={onClose}
      action={
        <Button size="sm" onClick={onUpdate}>
          {t('auto.components.UpdateCard.ec8fe71cfc', 'Update')}
        </Button>
      }
    />
  )
}
