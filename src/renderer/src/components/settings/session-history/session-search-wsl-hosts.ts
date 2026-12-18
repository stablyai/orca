/**
 * #68299: WSL hosts keep their own session search index, like paired servers, but the
 * remote-server catalog leaves them out and probes what it lists. Their rows read the host's
 * live WSL status instead, so Settings never dials, and never boots, a stopped distro (E9).
 */
import type { RuntimeHostConnectionState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import type { WslHostStatus } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { Translate } from '@/i18n/use-translate'

export type WslHostSessionSearchConnection = {
  state: RuntimeHostConnectionState
  /** Shown while the host is not connected. */
  offlineStatus: string
}

/** Only a running server is asked; a starting one reads as checking, anything else as offline. */
export function wslHostSessionSearchConnection(
  status: Pick<WslHostStatus, 'state'> | undefined,
  t: Translate
): WslHostSessionSearchConnection {
  const notRunning: WslHostSessionSearchConnection = {
    state: 'disconnected',
    offlineStatus: t(
      'sessionHistory.settings.wslHostNotRunning',
      'Not running. Start it to change session search.'
    )
  }
  // Failed, unverifiable, closed or not yet reported: not proof the distro is stopped.
  const unavailable: WslHostSessionSearchConnection = {
    state: 'disconnected',
    offlineStatus: t('sessionHistory.settings.wslHostUnavailable', 'Not available right now.')
  }
  switch (status?.state) {
    case 'ready':
      return { state: 'connected', offlineStatus: unavailable.offlineStatus }
    case 'connecting':
    case 'reconnecting':
      return { state: 'checking', offlineStatus: unavailable.offlineStatus }
    case 'distro-stopped':
    case 'idle':
      return notRunning
    case 'unverifiable':
    case 'failed':
    case 'closed':
    case undefined:
      return unavailable
  }
}
