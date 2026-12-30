import type { Translate } from '../../../i18n/mobile-i18n'
import { UPDATER_FAILURE_COPY } from '../../../../../src/shared/updater/updater-failure-copy'

type CodedUpdaterFailure = {
  message: string
  messageCode?: string
  messageParams?: Record<string, string | number>
}

/** A computer's updater failure in the phone's language; other codes and older hosts keep its English. */
export function hostUpdaterFailureText(failure: CodedUpdaterFailure, t: Translate): string {
  switch (failure.messageCode) {
    case 'restartToInstallFailedMac':
      return t(
        'host.updates.failure.restartToInstallFailedMac',
        UPDATER_FAILURE_COPY.restartToInstallFailedMac
      )
    case 'installerStartFailed':
      return t(
        'host.updates.failure.installerStartFailed',
        UPDATER_FAILURE_COPY.installerStartFailed
      )
    case 'runningInstancesCheckFailed':
      return t(
        'host.updates.failure.runningInstancesCheckFailed',
        UPDATER_FAILURE_COPY.runningInstancesCheckFailed
      )
    case 'serveRestartPrepareFailed':
      return t(
        'host.updates.failure.serveRestartPrepareFailed',
        UPDATER_FAILURE_COPY.serveRestartPrepareFailed
      )
    case 'serveNotSupervised':
      return t('host.updates.failure.serveNotSupervised', UPDATER_FAILURE_COPY.serveNotSupervised)
    case 'serveUpdateIncomplete': {
      const reason = failure.messageParams?.reason
      return typeof reason === 'string'
        ? t(
            'host.updates.failure.serveUpdateIncomplete',
            UPDATER_FAILURE_COPY.serveUpdateIncomplete,
            {
              reason
            }
          )
        : failure.message
    }
    case 'updateServerUnreachable':
      return serverUnreachable(t)
    case 'releaseNotReady':
      return t('host.updates.failure.releaseNotReady', UPDATER_FAILURE_COPY.releaseNotReady)
    case undefined:
    default:
      // Servers up to 1.4.328 send the network library's own text for a download that was cut off.
      return failure.message === 'terminated' || failure.message === 'fetch failed'
        ? serverUnreachable(t)
        : failure.message
  }
}

const serverUnreachable = (t: Translate): string =>
  t('host.updates.failure.updateServerUnreachable', UPDATER_FAILURE_COPY.updateServerUnreachable)
