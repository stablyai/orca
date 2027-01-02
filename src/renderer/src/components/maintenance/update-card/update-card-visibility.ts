// @protected-copy scope=file
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { appUpdateFailure } from './app-update-failure'
import type { AppState } from '@/store/types'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'

export function isUpdateCardVisible({
  status,
  dismissedVersion,
  updateUserInitiatedCycle,
  installFailure,
  statusBarShown,
  autoDismissed = false,
  collapsed
}: {
  status: UpdateStatus
  dismissedVersion: string | null
  updateUserInitiatedCycle: boolean
  installFailure: AppState['updateInstallFailure']
  /** Progress and failures that only need a retry then show there instead. */
  statusBarShown: boolean
  autoDismissed?: boolean
  collapsed: boolean
}): boolean {
  const isUserInitiated = 'userInitiated' in status && Boolean(status.userInitiated)
  if (status.state === 'downloaded' && status.requiredByTeam) {
    return status.teamRestart?.phase !== 'snoozed'
  }
  if (status.state === 'error' && status.requiredByTeam) {
    return true
  }
  if (
    statusBarShown &&
    (status.state === 'downloading' || appUpdateFailure(status, installFailure) !== null)
  ) {
    return false
  }

  if (status.state === 'checking' && !isUserInitiated) {
    return false
  }
  if (status.state === 'not-available' && (!isUserInitiated || autoDismissed)) {
    return false
  }
  if (status.state === 'idle' || (status.state === 'available' && status.automaticDownload)) {
    return false
  }
  if (
    status.state === 'available' &&
    dismissedVersion === status.version &&
    !updateUserInitiatedCycle
  ) {
    return false
  }
  return !(
    collapsed &&
    (status.state === 'downloading' || status.state === 'downloaded' || status.state === 'error')
  )
}

/** Both titles of an ordinary update: still to download, or waiting for a restart. */
export function updateOfferTitle(downloaded: boolean, t: Translate): string {
  return downloaded
    ? t('updates.ready.title', 'A new version of Orca is ready')
    : t('updates.available.title', 'A new version of Orca is available')
}

export function getUpdateCardAriaLabel(status: UpdateStatus, t: Translate = translate): string {
  switch (status.state) {
    case 'idle':
      return t('auto.components.UpdateCard.aria.statusIdle', 'Update status')
    case 'checking':
      return t('auto.components.UpdateCard.aria.statusChecking', 'Checking for updates')
    case 'not-available':
      if (status.delayedUpdate) {
        return t('auto.components.UpdateCard.aria.statusIdle', 'Update status')
      }
      return t('auto.components.UpdateCard.aria.statusLatest', "You're on the latest version")
    case 'available':
      return updateOfferTitle(false, t)
    case 'downloading':
      return t('auto.components.UpdateCard.aria.statusDownloading', 'Downloading update')
    case 'downloaded':
      return status.teamRestart && !status.installing
        ? t('auto.components.UpdateCard.aria.statusDownloaded', 'Update ready to install')
        : updateOfferTitle(true, t)
    case 'error':
      if (status.recovery?.kind === 'linux-package-install') {
        return updateOfferTitle(true, t)
      }
      if (status.messageCode === 'releaseNotReady') {
        return t('updates.releaseNotReady.title', 'No update yet')
      }
      if (status.messageCode === 'teamUpdatePolicy') {
        return t('settings.about.status.installBlocked', 'Install blocked')
      }
      if (status.recovery) {
        return updateOfferTitle(true, t)
      }
      if (status.installOnQuit) {
        return t('updates.installOnQuit.title', 'Update ready to install')
      }
      return status.installBlock
        ? t('updates.installBlock.waitingLabel', 'Update waiting')
        : t('auto.components.UpdateCard.aria.statusError', 'Update error')
  }
}
