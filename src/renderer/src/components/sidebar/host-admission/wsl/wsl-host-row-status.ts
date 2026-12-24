import type { ExecutionHostHealth } from '../../../../../../shared/execution-host/execution-host-health'
import { WSL_HOST_STATUS_DETAIL_COPY } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { RuntimeEnvironmentStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { WslHostStatus } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function isUnansweredRuntimeHostEntry(entry: RuntimeEnvironmentStatus | undefined): boolean {
  return entry?.snapshot?.unanswered === true
}

/** Liveness proves only the process, so a frozen server stays ready; rows say it didn't answer. */
export function wslHostStatusForDisplay(
  status: WslHostStatus | undefined,
  unanswered: boolean
): WslHostStatus | undefined {
  return unanswered && status?.state === 'ready' && !status.removalPending
    ? {
        ...status,
        state: 'unverifiable',
        detail: WSL_HOST_STATUS_DETAIL_COPY.orcadUnanswered,
        detailCode: 'orcadUnanswered'
      }
    : status
}

/** The WSL liveness verdict decides health except once the server itself answered. */
export function getWslHostRowHealth(
  serverHealth: ExecutionHostHealth,
  status: WslHostStatus | undefined
): ExecutionHostHealth {
  switch (status?.state) {
    case undefined:
    case 'ready':
      return serverHealth
    case 'connecting':
    case 'reconnecting':
      return 'connecting'
    case 'failed':
    case 'unverifiable':
      return 'error'
    case 'distro-stopped':
    case 'idle':
    case 'closed':
      return 'disconnected'
  }
}

export function getWslHostStatusLabel(
  status: WslHostStatus | undefined,
  t: Translate = translate
): string | null {
  if (status?.removalPending) {
    return t('auto.components.sidebar.wslHostRowStatus.removalPending', 'Removal didn’t finish')
  }
  switch (status?.state) {
    case undefined:
    case 'ready':
    case 'closed':
      return null
    case 'connecting':
      return t('auto.components.sidebar.wslHostRowStatus.connecting', 'Starting')
    case 'reconnecting':
      return t('auto.components.sidebar.wslHostRowStatus.reconnecting', 'Reconnecting')
    case 'distro-stopped':
      return t('auto.components.sidebar.wslHostRowStatus.distroStopped', 'Distro stopped')
    case 'unverifiable':
      return t('auto.components.sidebar.wslHostRowStatus.unverifiable', 'Can’t verify')
    case 'idle':
      return t('auto.components.sidebar.wslHostRowStatus.idle', 'Idle')
    case 'failed':
      return t('auto.components.sidebar.wslHostRowStatus.failed', 'Failed to start')
  }
}

/** #54432: a host nothing connected yet this run; muted, never an error. */
export function getWslHostNotConnectedLabel(t: Translate = translate): string {
  return t('auto.components.sidebar.wslHostRowStatus.notConnected', 'Not connected')
}

/** `notConnected`: the row reads disconnected with no WSL status of its own to say why. */
export function getWslHostRowDetail(
  status: WslHostStatus | undefined,
  t: Translate = translate,
  notConnected = false
): string {
  const kind = t('auto.components.sidebar.wslHostRowStatus.kind', 'WSL distro')
  const label =
    getWslHostStatusLabel(status, t) ?? (notConnected ? getWslHostNotConnectedLabel(t) : null)
  return label ? `${kind} · ${label}` : kind
}

export function getWslHostsTurnedOffLabel(t: Translate = translate): string {
  return t(
    'auto.components.sidebar.wslHostRowStatus.turnedOffInServers',
    'WSL hosts are turned off in Settings → Remote Orca servers'
  )
}

export function getWslHostsTurnOnLabel(t: Translate = translate): string {
  return t('auto.components.terminal.pane.WslHostUnavailableBanner.turnOn', 'Turn on')
}

export function getWslHostRowTurnedOffDetail(t: Translate = translate): string {
  return t(
    'auto.components.sidebar.wslHostRowStatus.turnedOffShortInServers',
    'Turned off in Settings → Remote Orca servers'
  )
}

export function getWslHostsPausedLabel(t: Translate = translate): string {
  return t(
    'auto.components.sidebar.wslHostRowStatus.paused',
    'WSL hosts are paused in this build. Your saved hosts and their projects keep working; adding hosts and moving projects onto them is paused.'
  )
}

export function getWslHostsPausedShortLabel(t: Translate = translate): string {
  return t(
    'auto.components.sidebar.wslHostRowStatus.pausedShort',
    'Adding WSL distros is paused in this build.'
  )
}

/** Explain missing orcad templates in dialogs; without them WSL hosts cannot run. */
export function getWslHostServerFilesMissingLabel(t: Translate = translate): string {
  return t(
    'auto.components.sidebar.wslHostRowStatus.serverFilesMissing',
    'This build of Orca can’t run WSL hosts (server files missing).'
  )
}

export function getWslHostRowServerFilesMissingDetail(t: Translate = translate): string {
  return t(
    'auto.components.sidebar.wslHostRowStatus.serverFilesMissingShort',
    'This build can’t run WSL hosts'
  )
}
