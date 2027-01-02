import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import type {
  ChangelogData,
  DelayedUpdate,
  LinuxPackageInstallRecovery,
  UpdateStatus
} from '#shared/updater/update-status-types'
import { isDelayedUpdatePending } from '#shared/updater/update-delay'
import { getReleaseNotesUrlForVersion } from '#shared/updater/release-channel'
import { isDismissibleUpdateError } from '#shared/updater/dismissible-update-error'
import { UpdateErrorCardContent, type UpdateErrorCardModel } from './UpdateErrorCardContent'
import { LinuxPackageInstallRecoveryCard } from './LinuxPackageInstallRecoveryCard'
import { formatUpdateDelayDate } from '../../settings/updates/update-delay-copy'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { UpdateCheckFeedback } from './UpdateCheckFeedback'
import { UpdateAvailableContent } from './UpdateAvailableCardContent'
import { UpdateDownloadingContent, UpdateReadyToInstallContent } from './UpdateDownloadCardContent'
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

export function UpdateCardStateContent({
  status,
  changelog,
  errorCard,
  linuxPackageRecovery,
  isLocalBuild,
  hasStartedDownload,
  localCliBusy,
  prefersReducedMotion,
  mediaFailed,
  mediaLoaded,
  onMediaError,
  onMediaLoad,
  onUpdate,
  onKeepChanges,
  onInstallRetry,
  onReadyRestart,
  onDismiss,
  onCollapse
}: {
  status: UpdateStatus
  changelog: ChangelogData | null
  errorCard: UpdateErrorCardModel | null
  linuxPackageRecovery: {
    recovery: LinuxPackageInstallRecovery
    diagnostic: string
  } | null
  isLocalBuild: boolean
  hasStartedDownload: boolean
  localCliBusy: boolean
  prefersReducedMotion: boolean
  mediaFailed: boolean
  mediaLoaded: boolean
  onMediaError: () => void
  onMediaLoad: () => void
  onUpdate: () => void
  onKeepChanges?: () => void
  onInstallRetry: () => void
  onReadyRestart: () => void
  onDismiss: () => void
  onCollapse: () => void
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
        onClose={onCollapse}
      />
    )
  }
  if (errorCard) {
    const dismissible = isDismissibleUpdateError(status)
    const closeKind = dismissible
      ? 'dismiss'
      : status.state === 'error' && status.requiredByTeam
        ? 'none'
        : 'minimize'
    return (
      <UpdateErrorCardContent
        {...errorCard}
        closeKind={closeKind}
        onClose={dismissible ? onDismiss : onCollapse}
      />
    )
  }
  if (status.state === 'downloaded') {
    if (status.installing) {
      return (
        <div className="flex flex-col gap-3 p-4" aria-busy="true">
          <div className="flex items-center gap-2">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
            <h3 className="text-sm font-semibold">
              {t('updates.installBlock.preparingTitle', 'Preparing your update')}
            </h3>
          </div>
          <p className="text-sm text-muted-foreground">
            {t(
              'updates.installBlock.preparingSummary',
              'Checking running Orca instances before restarting.'
            )}
          </p>
        </div>
      )
    }
    if (status.teamRestart) {
      return (
        <RequiredUpdateRestartContent
          version={status.version}
          restart={status.teamRestart}
          requiredByOrca={status.requiredByOrca}
          onRestart={onInstallRetry}
        />
      )
    }
    return hasStartedDownload &&
      !status.automaticDownload &&
      !status.requiredByTeam &&
      !localCliBusy ? (
      <div className="p-4">
        <p className="text-sm">{t('auto.components.UpdateCard.09a55c39b5', 'Installing...')}</p>
      </div>
    ) : (
      <UpdateReadyToInstallContent
        version={status.version}
        requiredByTeam={status.requiredByTeam}
        requiredByOrca={status.requiredByOrca}
        automaticInstallHeld={status.automaticInstallHeld}
        localCliBusy={localCliBusy}
        onRestart={onReadyRestart}
        onClose={onCollapse}
      />
    )
  }
  if (status.state === 'downloading') {
    return (
      <UpdateDownloadingContent
        version={status.version}
        percent={status.percent}
        changelog={changelog}
        prefersReducedMotion={prefersReducedMotion}
        mediaFailed={mediaFailed}
        mediaLoaded={mediaLoaded}
        onMediaError={onMediaError}
        onMediaLoad={onMediaLoad}
        onCollapse={onCollapse}
        showReleaseNotes={!isLocalBuild}
      />
    )
  }
  if (status.state !== 'available') {
    return null
  }
  const releaseUrl = isLocalBuild
    ? undefined
    : (status.releaseUrl ?? getReleaseNotesUrlForVersion(status.version))
  return (
    <UpdateAvailableContent
      version={status.version}
      releaseUrl={releaseUrl}
      changelog={changelog}
      prefersReducedMotion={prefersReducedMotion}
      mediaFailed={mediaFailed}
      mediaLoaded={mediaLoaded}
      onMediaError={onMediaError}
      onMediaLoad={onMediaLoad}
      onUpdate={onUpdate}
      onClose={onDismiss}
      externallyManaged={status.externallyManaged}
      selfBuilt={status.selfBuilt}
      onKeepChanges={onKeepChanges}
    />
  )
}
