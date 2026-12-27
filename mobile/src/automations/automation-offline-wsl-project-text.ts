import { wslSetVersion2Command } from '../../../src/shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { Translate } from '../i18n/mobile-i18n'

// The phone cannot move, convert or remove these projects, so it does not reuse the shared copy.
export function offlineWslProjectText(distro: string, t: Translate): string {
  return t(
    'automations.mobile.wslBridgeOffline',
    'Projects in {{distro}} opened from Windows are offline. On your computer, move them to the {{distro}} host, or remove them from Orca. If {{distro}} uses WSL 1, convert it there first: {{command}}',
    { distro, command: wslSetVersion2Command(distro) }
  )
}

export function offlineWslDriveProjectText(distro: string, t: Translate): string {
  return t(
    'automations.mobile.wslBridgeOfflineDrive',
    'Windows-drive projects opened through {{distro}} are offline. On your computer, open them at their Windows drive path, or remove them from Orca.',
    { distro }
  )
}
