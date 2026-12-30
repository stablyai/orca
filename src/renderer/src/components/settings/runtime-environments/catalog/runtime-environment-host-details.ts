import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  evaluateRuntimeStatusCompat,
  type RuntimeCompatVerdict
} from '../../../../../../shared/remote-runtime/protocol/protocol-compat'
import { describeRuntimeCompatBlock } from '@/runtime/hosts/display/runtime-host-copy'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  runtimeHostConnectionState,
  type RuntimeHostConnectionState as RuntimeServerConnectionState
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'

export type RuntimeHostDetails = {
  status: 'loading' | 'ready' | 'error'
  runtimeStatus: RuntimeStatus | null
  /** Independent control-transport evidence when the status probe fails. */
  remoteControl?: RuntimeStatus['remoteControl'] | null
  compatibility: RuntimeCompatVerdict | null
  error: string | null
}

function isTransportConnected(details: RuntimeHostDetails): boolean {
  return details.remoteControl?.state === 'ready'
}

export function evaluateHostDetails(status: RuntimeStatus): RuntimeCompatVerdict {
  return evaluateRuntimeStatusCompat(status)
}

export function getHostDetailsDescription(
  details: RuntimeHostDetails | undefined,
  t: Translate,
  host: string
): string | null {
  if (!details || details.status === 'loading') {
    return null
  }
  if (details.status === 'error' && !isTransportConnected(details)) {
    return details.error
  }
  if (details.compatibility?.kind === 'blocked') {
    return describeRuntimeCompatBlock(details.compatibility, t, host)
  }
  if (details.runtimeStatus === null && details.compatibility === null) {
    const unavailableDescription = t(
      'auto.components.settings.RuntimeEnvironmentsPane.serverRuntimeUnavailableDescription',
      'SSH transport is connected, but the Orca runtime did not answer. The host may still be running.'
    )
    return details.error ? `${unavailableDescription} ${details.error}` : unavailableDescription
  }
  return null
}

export function getRuntimeCapabilitiesSummary(
  status: RuntimeStatus | null | undefined,
  t: Translate = translate
): string {
  const capabilities = status?.capabilities ?? []
  if (capabilities.length === 0) {
    return t(
      'auto.components.settings.RuntimeEnvironmentsPane.4b5c6d7e8f',
      'No capabilities reported'
    )
  }
  const visibleCapabilities = capabilities.slice(0, 3).join(', ')
  const hiddenCount = capabilities.length - 3
  return hiddenCount > 0 ? `${visibleCapabilities} +${hiddenCount}` : visibleCapabilities
}

export function isRuntimeEnvironmentRemovalBlocked(
  activeRuntimeEnvironmentId: string | null | undefined,
  environmentId: string
): boolean {
  return activeRuntimeEnvironmentId === environmentId
}

export function getRuntimeServerConnectionState(
  details: RuntimeHostDetails | undefined
): RuntimeServerConnectionState {
  if (!details || details.status === 'loading') {
    return 'checking'
  }
  if (details.compatibility?.kind === 'blocked') {
    return 'disconnected'
  }
  // Compatibility verdicts prove runtime availability even when older clients omit full status.
  if (
    details.status === 'ready' &&
    details.runtimeStatus === null &&
    details.compatibility !== null
  ) {
    return 'connected'
  }
  return runtimeHostConnectionState({
    hasStatusEntry: true,
    status: details.runtimeStatus,
    remoteControl: details.remoteControl,
    // Ready details prove only transport; older/failed probes can omit runtime status, and errors need reachability diagnostics.
    transportStatus: details.status === 'ready' ? 'connected' : 'disconnected'
  })
}

export function getRuntimeServerConnectionLabel(
  state: RuntimeServerConnectionState,
  t: Translate = translate
): string {
  switch (state) {
    case 'connected':
      return t('auto.components.settings.RuntimeEnvironmentsPane.serverConnected', 'Connected')
    case 'runtime-unavailable':
      return t(
        'auto.components.settings.RuntimeEnvironmentsPane.serverRuntimeUnavailable',
        'Orca unavailable'
      )
    case 'workspace-window-closed':
      return t(
        'auto.components.settings.RuntimeEnvironmentsPane.serverWorkspaceWindowClosed',
        'Workspace window closed'
      )
    case 'reconnecting':
      return t(
        'auto.components.settings.RuntimeEnvironmentsPane.serverReconnecting',
        'Reconnecting'
      )
    case 'checking':
      return t('auto.components.settings.RuntimeEnvironmentsPane.serverChecking', 'Checking…')
    case 'disconnected':
      return t(
        'auto.components.settings.RuntimeEnvironmentsPane.serverDisconnected',
        'Disconnected'
      )
  }
}
