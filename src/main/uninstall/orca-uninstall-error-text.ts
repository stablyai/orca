import { translateMain } from '../i18n/main-i18n'
import { errorMessage } from '../../shared/errors/error-message'

/** The first line of an error, for one short row detail. */
export function orcaUninstallErrorText(error: unknown): string {
  const line = errorMessage(error).split('\n')[0]
  // Daemon-stop errors stay English at the throw site; some of those modules also ship in orcad.
  switch (line) {
    case 'Could not verify which terminal daemons are running.':
      return translateMain(
        'settings.uninstall.detail.daemonsUnverified',
        'Could not verify which terminal daemons are running.'
      )
    case 'Could not confirm that the terminal background process stopped.':
      return translateMain(
        'settings.uninstall.detail.daemonStopUnconfirmed',
        'Could not confirm that the terminal background process stopped.'
      )
    case 'A different terminal daemon started. Review the uninstall plan again.':
      return translateMain(
        'settings.uninstall.detail.daemonReplaced',
        'A different terminal daemon started. Review the uninstall plan again.'
      )
    case 'Could not confirm that the retired macOS terminal service stopped.':
      return translateMain(
        'settings.uninstall.detail.retiredMacServiceStopUnconfirmed',
        'Could not confirm that the retired macOS terminal service stopped.'
      )
    case 'The terminal background process is still running.':
      return translateMain(
        'settings.uninstall.detail.daemonStillRunning',
        'The terminal background process is still running.'
      )
    case 'Could not verify the macOS terminal service PID':
      return translateMain(
        'settings.uninstall.detail.macServicePidUnverified',
        'Could not verify the macOS terminal service PID'
      )
    case 'Too many macOS terminal services to recover safely':
      return translateMain(
        'settings.uninstall.detail.macServicesTooMany',
        'Too many macOS terminal services to recover safely'
      )
    case 'Could not release the macOS terminal service.':
      return translateMain(
        'settings.uninstall.detail.macServiceReleaseFailed',
        'Could not release the macOS terminal service.'
      )
    default:
      return line
  }
}
