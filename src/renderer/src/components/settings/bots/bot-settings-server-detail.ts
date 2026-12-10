// Why a server group in Settings › Bots can't show its bots. A paired machine's own WSL host is
// reached through that machine: only that machine starts or updates it, so its line says so.
import type { Translate } from '@/i18n/use-translate'
import { relayedWslHostOf } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { BotSettingsComputer } from './bot-settings-computers'

export function botSettingsServerDetail(
  computer: BotSettingsComputer,
  t: Translate
): string | null {
  const host = computer.name
  const relayed = relayedWslHostOf(computer.hostId)
  const machine = relayed?.pairedName
  if (computer.state === 'update-needed') {
    return relayed
      ? t(
          'settings.bots.group.relayedWslUpdateNeeded',
          'Update Orca in this WSL host on {{machine}} to manage its bots here',
          { machine }
        )
      : t('settings.bots.group.updateNeeded', 'Update Orca on {{host}} to manage its bots here', {
          host
        })
  }
  if (computer.state === 'offline') {
    return relayed?.stopped
      ? t(
          'settings.bots.group.relayedWslStopped',
          'This WSL host is stopped. Start it in Orca on {{machine}} to manage its bots here',
          { machine }
        )
      : t('settings.bots.group.offline', 'Can’t reach {{host}}', { host })
  }
  return null
}
