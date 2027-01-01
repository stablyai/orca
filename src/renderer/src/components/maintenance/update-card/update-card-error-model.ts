// @protected-copy scope=file
import { getUpdateInstallBlockGuidance } from './update-install-block-guidance'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import type { UpdateErrorCardModel } from './UpdateErrorCardContent'
import {
  isWindowsSignatureCheckUnavailableFailure,
  isWindowsSignatureMismatchFailure,
  isWindowsSignatureUnverifiedFailure
} from '#shared/updater/updater-windows-signature-check'
import { getReleaseNotesUrlForVersion } from '#shared/updater/release-channel'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { updaterMessageText } from '@/app-shell/updates/updater-message-copy'
import { isHttp2ProtocolError } from './update-card-visibility'

export function buildUpdateCardErrorModel(
  {
    status,
    isLocalBuild,
    cachedVersion,
    installError,
    compatibilityRelaunching,
    compatibilitySetupError,
    onChooseLocalBuild,
    onEnableHttp1Compatibility,
    onRetryDownload,
    onRecheck,
    onInstallRetry,
    onQuitToInstall
  }: {
    status: UpdateStatus
    isLocalBuild: boolean
    cachedVersion: string | null
    installError: string | null
    compatibilityRelaunching: boolean
    compatibilitySetupError: string | null
    onChooseLocalBuild: () => void
    onEnableHttp1Compatibility: () => void
    onRetryDownload: () => void
    onRecheck: () => void
    onInstallRetry: () => void
    onQuitToInstall: () => void
  },
  t: Translate = translate
): UpdateErrorCardModel | null {
  if (status.state === 'downloaded' && status.installing) {
    return null
  }
  if (
    (status.state === 'downloaded' || status.state === 'error') &&
    status.installOnQuit &&
    status.version &&
    (status.state === 'error' || installError)
  ) {
    return {
      variant: 'waiting',
      title: t('updates.installOnQuit.title', 'Update ready to install'),
      summary: t('updates.installOnQuit.summary', 'Quit Orca. Reopen after installation.'),
      // Coded messages are retry instructions with no cause; only uncoded host text is a diagnostic.
      detail:
        installError ??
        (status.state === 'error' && !status.messageCode ? status.message : undefined),
      compactActions: true,
      primaryAction: {
        label: t('updates.installOnQuit.quit', 'Quit Orca'),
        onClick: onQuitToInstall
      },
      deferLabel: t('updates.installOnQuit.later', 'Later')
    }
  }
  if (status.state !== 'error') {
    return status.state === 'downloaded' && installError
      ? {
          title: t('auto.components.UpdateCard.4cf109845a', 'Update Error'),
          summary: t(
            'auto.components.UpdateCard.restartToInstallFailed',
            'Could not restart to install the update.'
          ),
          detail: installError,
          releaseUrl: isLocalBuild ? undefined : getReleaseNotesUrlForVersion(status.version),
          primaryAction: {
            label: t('auto.components.UpdateCard.2c2d3e03ca', 'Try Again'),
            onClick: onInstallRetry
          }
        }
      : null
  }
  // Raw checks below match the host's English; display text translates known codes.
  const message = updaterMessageText(status)
  // Covers more than a full ban, so show the host's reason and offer no way around it.
  if (status.messageCode === 'teamUpdatePolicy') {
    return {
      title: t('settings.about.status.installBlocked', 'Install blocked'),
      summary: message
    }
  }
  if (status.installBlock && status.retryAction === 'install' && status.retryable !== false) {
    return {
      variant: 'waiting',
      ...getUpdateInstallBlockGuidance(status.installBlock, t),
      blockers: status.installBlock.instances,
      detail: message,
      deferLabel: t('updates.installBlock.later', 'Later'),
      footnote: {
        text: t(
          'updates.installBlock.retainedDownload',
          'Orca stays open. No need to download again.'
        )
      },
      primaryAction: {
        label: t('updates.installBlock.retryInstallation', 'Retry installation'),
        onClick: onInstallRetry
      }
    }
  }
  if (status.retryAction === 'install' && status.retryable !== false) {
    return {
      title: t('auto.components.UpdateCard.4cf109845a', 'Update Error'),
      summary: message,
      detail: installError ?? message,
      releaseUrl: isLocalBuild
        ? undefined
        : getReleaseNotesUrlForVersion(status.version ?? cachedVersion),
      primaryAction: {
        label: t('auto.components.UpdateCard.2c2d3e03ca', 'Try Again'),
        onClick: onInstallRetry
      }
    }
  }
  if (isLocalBuild) {
    return {
      title: cachedVersion
        ? t('auto.components.UpdateCard.8cf17b10af', 'Local Build Error')
        : t('auto.components.UpdateCard.a4650b0dc4', 'Could Not Use Local Build'),
      summary: cachedVersion
        ? t('auto.components.UpdateCard.b1e390250d', 'Could not complete the local build switch.')
        : t('auto.components.UpdateCard.d29740d175', 'The selected build could not be used.'),
      detail: message,
      primaryAction: {
        label: t('auto.components.UpdateCard.37d45c9ec1', 'Choose Another Build'),
        onClick: onChooseLocalBuild
      }
    }
  }
  if (isHttp2ProtocolError(status.message)) {
    return {
      variant: 'http1Compatibility',
      title: t('auto.components.UpdateCard.1339b82cee', 'HTTP/2 Download Blocked'),
      summary: t(
        'auto.components.UpdateCard.http1RetryAvailable',
        'Orca can retry through HTTP/1.1 compatibility mode.'
      ),
      explainer: t(
        'auto.components.UpdateCard.90559b14e3',
        'This turns on a process-wide Electron networking switch after restart. Use it for corporate VPNs or proxies that reject HTTP/2 update downloads.'
      ),
      detail: compatibilitySetupError ?? message,
      releaseUrl: getReleaseNotesUrlForVersion(cachedVersion),
      primaryAction: {
        label: t('auto.components.UpdateCard.933c6fdf5b', 'Enable & Restart'),
        pendingLabel: t('auto.components.UpdateCard.restarting', 'Restarting...'),
        isPending: compatibilityRelaunching,
        onClick: onEnableHttp1Compatibility
      }
    }
  }
  if (isWindowsSignatureMismatchFailure(status.message)) {
    return {
      variant: 'security',
      title: t('auto.components.UpdateCard.5b309b19f3', "Update Wasn't Installed"),
      summary: isWindowsSignatureUnverifiedFailure(status.message)
        ? t(
            'auto.components.UpdateCard.windowsSignatureUnverified',
            "Windows couldn't verify the installer's signature, so we stopped the update. Don't run this download; get Orca from the official releases."
          )
        : t(
            'auto.components.UpdateCard.092f09fc14',
            "The installer's publisher doesn't match Orca, so we stopped the update. Don't install this download; check official releases for a corrected version."
          ),
      detail: message,
      releaseUrl: getReleaseNotesUrlForVersion(null),
      manualLabel: t('auto.components.UpdateCard.c9ff9b9ec2', 'Check official releases')
    }
  }
  if (isWindowsSignatureCheckUnavailableFailure(status.message)) {
    return {
      title: t('auto.components.UpdateCard.e944c2de43', 'Update Verification Blocked'),
      summary: t(
        'auto.components.UpdateCard.a05992a26b',
        "The signature check couldn't run — usually because antivirus software blocked it. Retry the download, or get the installer from our official releases."
      ),
      detail: message,
      releaseUrl: getReleaseNotesUrlForVersion(cachedVersion),
      primaryAction: {
        label: t('auto.components.UpdateCard.48565a32bc', 'Retry Download'),
        onClick: onRetryDownload
      }
    }
  }
  if (status.messageCode === 'releaseNotReady') {
    return {
      variant: 'waiting',
      // appUpdateNotice hides this status, so there is no status-bar entry to minimize to.
      closeKind: 'dismiss',
      title: t('updates.releaseNotReady.title', 'No update yet'),
      summary: message,
      primaryAction: {
        label: t('auto.components.UpdateCard.6b0085010d', 'Re-check'),
        onClick: onRecheck
      }
    }
  }
  return {
    title: cachedVersion
      ? t('auto.components.UpdateCard.4cf109845a', 'Update Error')
      : t('auto.components.UpdateCard.updateCheckFailed', 'Update Check Failed'),
    summary:
      cachedVersion && status.retryable === false
        ? message
        : cachedVersion
          ? t('auto.components.UpdateCard.updateIncomplete', 'Could not complete the update.')
          : t('auto.components.UpdateCard.checkFailed', 'Could not check for updates.'),
    detail: message,
    releaseUrl: getReleaseNotesUrlForVersion(cachedVersion),
    primaryAction:
      cachedVersion && status.retryable !== false
        ? {
            label: t('auto.components.UpdateCard.48565a32bc', 'Retry Download'),
            onClick: onRetryDownload
          }
        : !cachedVersion
          ? {
              label: t('auto.components.UpdateCard.6b0085010d', 'Re-check'),
              onClick: onRecheck
            }
          : undefined
  }
}
