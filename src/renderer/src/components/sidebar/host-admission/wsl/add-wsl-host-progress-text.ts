import { translate } from '@/i18n/i18n'
import type { WslHostAddProgress } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { wslHostStatusDetailMessage } from '@/runtime/hosts/wsl/wsl-host-failure-text'

/** What a long Add waits for: a named wait first, else a cold distro's boot, else the generic hint. */
export function wslHostAddProgressMessage(progress: WslHostAddProgress): string | null {
  const detail = wslHostStatusDetailMessage(progress)
  if (detail !== null) {
    return detail
  }
  return progress.stage === 'starting-distro'
    ? translate(
        'auto.components.sidebar.AddWslHostFormPanel.startingDistro',
        'Starting {{distro}}…',
        {
          distro: progress.distro
        }
      )
    : null
}
