import { translate } from '@/i18n/i18n'

export function sshSyncConflictMessage(changed: number): string {
  return changed > 0
    ? translate(
        'settings.ssh.syncPartial',
        'Synced other changes and skipped hosts edited during sync. To apply the config, sync again in Settings → SSH Hosts.'
      )
    : translate(
        'settings.ssh.syncConflict',
        'Skipped hosts edited during sync. To apply the config, sync again in Settings → SSH Hosts.'
      )
}
