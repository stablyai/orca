import { wslSetVersion2Command } from '../../../src/shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { wslBridgeOfflineRefusal } from '../../../src/shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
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

export function offlineWslDriveWorkspaceText(distro: string, t: Translate): string {
  return t(
    'session.failure.wslDriveWorkspaceOffline',
    'This workspace is inside {{distro}}, which Orca no longer opens from Windows. On your computer, remove it from Orca (its files stay in {{distro}}), or open it from a WSL terminal.',
    { distro }
  )
}

/** The computer's refusal of an offline WSL project; null for any other error. */
export function offlineWslRefusalText(message: string | undefined, t: Translate): string | null {
  const offline = wslBridgeOfflineRefusal(message)
  if (!offline) {
    return null
  }
  const { distro, drive, driveProject } = offline
  return driveProject
    ? offlineWslDriveWorkspaceText(distro, t)
    : drive
      ? offlineWslDriveProjectText(distro, t)
      : offlineWslProjectText(distro, t)
}
