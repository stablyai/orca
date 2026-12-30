// The computer New bot opens on: the owner's default host when it can take a bot right now (a WSL
// owner's bot then runs the agent signed in there), else this computer. Opening never wakes a host.
import { useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isWindowsDesktopClient } from '@/lib/files/os-open/windows-path-access'
import { defaultCreationHost } from '@/runtime/hosts/selection/default-creation-host'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { windowsRuntimeDefaultWslDistro } from '../../../../../shared/execution-host/windows-runtime-default-wsl-distro'
import { sameWslDistroName } from '../../../../../shared/file-access/windows-path-access'
import type { BotCreateHost } from './bot-create-hosts'

export type BotCreateDefaultHost = {
  hostId: ExecutionHostId
  /** The owner's default host when it can't take a bot now, so New bot opened on this computer. */
  unavailable: BotCreateHost | null
}

const THIS_COMPUTER: BotCreateDefaultHost = { hostId: LOCAL_EXECUTION_HOST_ID, unavailable: null }

export function botCreateDefaultHost(input: {
  hosts: readonly BotCreateHost[]
  /** The default host for new projects. */
  focusedHostId: ExecutionHostId
  /** The Windows runtime default's distro, while this computer is that default host. */
  windowsRuntimeDistro: string | null
  /** A paired web window's own computer is its one server, already the bots' home there. */
  pairedWeb: boolean
}): BotCreateDefaultHost {
  if (input.pairedWeb) {
    const server = input.hosts.find((host) => host.own)
    return server ? { hostId: server.hostId, unavailable: null } : THIS_COMPUTER
  }
  const distro = input.windowsRuntimeDistro
  const candidate =
    input.focusedHostId !== LOCAL_EXECUTION_HOST_ID
      ? input.hosts.find((host) => host.hostId === input.focusedHostId)
      : distro
        ? input.hosts.find((host) => host.wslDistro && sameWslDistroName(host.wslDistro, distro))
        : undefined
  if (!candidate || candidate.hostId === LOCAL_EXECUTION_HOST_ID) {
    return THIS_COMPUTER
  }
  // Only a connected host that runs bots: a sleeping or stopped WSL host is woken by the owner's pick.
  return candidate.blocked || candidate.sleeping || candidate.waking
    ? { ...THIS_COMPUTER, unavailable: candidate }
    : { hostId: candidate.hostId, unavailable: null }
}

/** {@link botCreateDefaultHost} from this window's settings, chosen once per open: a host that comes
 *  up later doesn't move a dialog the owner may be using. */
export function useBotCreateDefaultHost(
  hosts: readonly BotCreateHost[],
  open: boolean
): BotCreateDefaultHost {
  const settings = useAppStoreKey('settings')
  const target = defaultCreationHost(settings)
  const focusedHostId =
    target.kind === 'environment'
      ? toRuntimeExecutionHostId(target.environmentId)
      : LOCAL_EXECUTION_HOST_ID
  const live = botCreateDefaultHost({
    hosts,
    focusedHostId,
    windowsRuntimeDistro: windowsRuntimeDefaultWslDistro(
      settings,
      focusedHostId,
      isWindowsDesktopClient()
    ),
    pairedWeb: isPairedWebClientWindow()
  })
  const [seed, setSeed] = useState<ExecutionHostId | null>(null)
  if (open && seed === null) {
    setSeed(live.hostId)
  } else if (!open && seed !== null) {
    setSeed(null)
  }
  // A seeded host that drops (goes idle, offline) hands back to this computer, never waits on a wake.
  const seeded = open && seed !== null && live.unavailable?.hostId !== seed ? seed : null
  const hostId = seeded ?? live.hostId
  return { hostId, unavailable: hostId === LOCAL_EXECUTION_HOST_ID ? live.unavailable : null }
}

/** Why New bot opened on this computer and not the owner's default host. */
export function botCreateDefaultUnavailableHint(
  host: BotCreateHost,
  t: Translate = translate
): string {
  if (host.sleeping) {
    return t(
      'bots.new.defaultHostAsleep',
      'Your default host {{host}} is asleep. Pick it to wake it and make the bot there.',
      { host: host.label }
    )
  }
  return host.blocked === 'no-bots'
    ? t('bots.new.defaultHostNoBots', 'Orca on your default host {{host}} can’t run bots yet.', {
        host: host.label
      })
    : t(
        'bots.new.defaultHostNotConnected',
        'Your default host {{host}} isn’t connected. Connect it to make the bot there.',
        { host: host.label }
      )
}
