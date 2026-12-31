/** An offline-bridge refusal in the locale's words, saying "on that computer" when a paired one refused. */
import type { Translate } from '@/i18n/use-translate'

let hasNoOwnProjectIn: (distro: string) => boolean = () => false

/** Set at startup: importing the store here would be a cycle. */
export function setNoOwnWslProjectCheck(check: (distro: string) => boolean): void {
  hasNoOwnProjectIn = check
}

export function wslBridgeOfflineRefusalText(
  kind: 'project' | 'drive' | 'driveProject',
  values: { distro?: string; command?: string },
  t: Translate
): string {
  // Only the refusal's text arrives, and a chat keeps it for later runs, so it doesn't say who refused.
  const paired = values.distro !== undefined && hasNoOwnProjectIn(values.distro)
  switch (kind) {
    case 'driveProject':
      return paired
        ? t(
            'wslMove.offline.driveProjectRefusalPaired',
            'This workspace is inside {{distro}} on another computer, where Orca no longer opens it from Windows. On that computer, remove it from Orca (its files stay in {{distro}}), or open it from a WSL terminal.',
            values
          )
        : t(
            'wslMove.offline.driveProjectRefusal',
            'This workspace is inside {{distro}}, which Orca no longer opens from Windows. Remove it from Orca (its files stay in {{distro}}), or open it from a WSL terminal.',
            values
          )
    case 'drive':
      return paired
        ? t(
            'wslMove.offline.driveRefusalPaired',
            'Windows-drive projects opened through {{distro}} on another computer are offline. On that computer, open them at their Windows drive path, or remove them from Orca.',
            values
          )
        : t(
            'wslMove.offline.driveRefusal',
            'Windows-drive projects opened through {{distro}} are offline. Open them at their Windows drive path, or remove them from Orca.',
            values
          )
    case 'project':
      return paired
        ? t(
            'wslMove.offline.refusalPaired',
            'Projects in {{distro}} opened from Windows on another computer are offline. On that computer, move them to the {{distro}} host, or remove them from Orca. If {{distro}} uses WSL 1, convert it there first: {{command}}',
            values
          )
        : t(
            'wslMove.offline.refusal',
            'Projects in {{distro}} opened from Windows are offline. Move them to the {{distro}} host, or remove them from Orca. If {{distro}} uses WSL 1, convert it first: {{command}}',
            values
          )
  }
}
