// A paired machine's own WSL host in the sidebar's host menu: only that machine updates or starts
// it, so its line says where, not just that it is unreachable.
import { relayedWslHostOf } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { Translate } from '@/i18n/use-translate'
import type { SidebarHostOption } from './sidebar-host-options'

export function relayedWslHostMetadata(
  host: Pick<SidebarHostOption, 'id' | 'health'>,
  t: Translate
): string | null {
  const relayed = relayedWslHostOf(host.id)
  if (relayed?.needsUpdate) {
    return t(
      'hosts.relayedWsl.needsUpdate',
      'Update Quibo on {{distro}} to open its projects here',
      { distro: relayed.distro }
    )
  }
  if (relayed?.idle && host.health === 'suspended') {
    return t('hosts.relayedWsl.asleep', 'Asleep on {{machine}}', { machine: relayed.pairedName })
  }
  if (relayed?.stopped) {
    return t('hosts.relayedWsl.stopped', 'Stopped. Start it in Quibo on {{machine}}', {
      machine: relayed.pairedName
    })
  }
  return null
}
