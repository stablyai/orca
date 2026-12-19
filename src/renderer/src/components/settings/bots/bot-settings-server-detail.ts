// Why a server group in Settings › Bots can't show its bots. A paired machine's own WSL host is
// reached through that machine: only that machine starts or updates it, so its line says so.
import type { Translate } from '@/i18n/use-translate'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { relayedWslHostOf } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { BotSettingsComputer } from './bot-settings-computers'
import { useAppStore } from '@/store'
import { isRelayedWslMachineLive } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-statuses'

/** A server group's line and, when a Wake can reach its machine, the relayed host to wake. */
export function useBotSettingsServerDetail(
  computer: BotSettingsComputer,
  t: Translate,
  relayed: RelayedWslHostView | null
): { detail: string | null; wake: RelayedWslHostView | null } {
  const machineConnected = useAppStore((state) =>
    relayed ? isRelayedWslMachineLive(state, relayed.pairedEnvironmentId) : false
  )
  return {
    detail: botSettingsServerDetail(computer, t, relayed, machineConnected),
    wake: relayed && relayedWslHostAwaitsWake(computer, relayed, machineConnected) ? relayed : null
  }
}

/** Asleep, with a Wake that can work: only while its machine is in contact, as the sidebar shows it.
 *  Otherwise the listing may be a stale one, and a Wake could not reach the machine anyway. */
export function relayedWslHostAwaitsWake(
  computer: BotSettingsComputer,
  relayed: RelayedWslHostView | null,
  machineConnected: boolean
): boolean {
  return (
    computer.state === 'offline' && relayed?.idle === true && !relayed.stopped && machineConnected
  )
}

export function botSettingsServerDetail(
  computer: BotSettingsComputer,
  t: Translate,
  relayed: RelayedWslHostView | null = relayedWslHostOf(computer.hostId),
  machineConnected = false
): string | null {
  const host = computer.name
  const machine = relayed?.pairedName
  if (relayedWslHostAwaitsWake(computer, relayed, machineConnected)) {
    // Orca on its machine stopped it idle: a person's Wake or opening its work wakes it, nothing
    // automatic does.
    return t(
      'settings.bots.group.relayedWslIdle',
      'This WSL host is asleep on {{machine}}. Wake it, or open one of its workspaces, to manage its bots here',
      { machine }
    )
  }
  if (computer.state === 'offline') {
    return relayed?.stopped
      ? t(
          'settings.bots.group.relayedWslStopped',
          'This WSL host is stopped. Start it in Quibo on {{machine}} to manage its bots here',
          { machine }
        )
      : t('settings.bots.group.offline', 'Can’t reach {{host}}', { host })
  }
  if (computer.state === 'update-needed') {
    return relayed
      ? t(
          'settings.bots.group.relayedWslUpdateNeeded',
          'Update Quibo in this WSL host on {{machine}} to manage its bots here',
          { machine }
        )
      : t('settings.bots.group.updateNeeded', 'Update Quibo on {{host}} to manage its bots here', {
          host
        })
  }
  return null
}
