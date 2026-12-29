import {
  getRuntimeSshAccess,
  runtimePairingRepairRoute,
  type PublicKnownRuntimeEnvironment,
  type RuntimePairingRepairRoute
} from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { resolveHostDisplay } from '../../../../../../shared/execution-host/host-display-resolution'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  isConnectedRuntimeHostState,
  type RuntimeHostConnectionState as RuntimeServerConnectionState
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isSshUserDisconnectedMessage } from '#shared/remote-runtime/ssh/ssh-user-disconnect-message'
import type { SshConnectionStatus } from '#shared/remote-runtime/ssh/ssh-types'
import {
  evaluateHostDetails,
  getHostDetailsDescription,
  getRuntimeServerConnectionState,
  type RuntimeHostDetails
} from '../catalog/runtime-environment-host-details'

export type RuntimeServerRowState = {
  effectiveDetails: RuntimeHostDetails | undefined
  connectionState: RuntimeServerConnectionState
  isReachable: boolean
  accessRevoked: boolean
  repairRoute: RuntimePairingRepairRoute
  /** What went wrong, in full; the row truncates it to one line. */
  problem: string | null
  probeFailed: boolean
  sshDisconnected: boolean
  managedStatusError: string | null
  compatibilityBlocked: boolean
  /** The host now runs a different server that refuses this computer's pairing. */
  serverReplaced: boolean
  /** Last answered status, kept across a lost probe. */
  descriptorStatus: RuntimeStatus | null | undefined
  hostDescriptorText: string | null
  title: string
}

const selectEntry = (entry: RuntimeEnvironmentStatus | undefined) => entry

function classifySshDisconnect(
  sshTargetId: string | null,
  sshStatus: SshConnectionStatus | undefined,
  entry: RuntimeEnvironmentStatus | undefined,
  connectionState: RuntimeServerConnectionState,
  details: RuntimeHostDetails | undefined,
  managedStatusError: string | null
) {
  const probeError = details?.error
  const sshRefusal = sshTargetId !== null && isSshUserDisconnectedMessage(probeError ?? '')
  const managedSshRefusal =
    sshTargetId !== null && isSshUserDisconnectedMessage(managedStatusError ?? '')
  const snapshot = entry?.snapshot
  const sshDisconnected =
    connectionState === 'disconnected' &&
    !(snapshot?.verification === 'blocked' && !snapshot.retired) &&
    details?.compatibility?.kind !== 'blocked' &&
    (sshStatus === 'disconnected' || sshStatus === undefined) &&
    (sshRefusal || (managedSshRefusal && (!probeError || snapshot?.retired === true)))
  return {
    sshDisconnected,
    managedStatusError: managedSshRefusal ? null : managedStatusError,
    showProbeError: !sshDisconnected && !sshRefusal,
    probeFailed:
      !isConnectedRuntimeHostState(connectionState) &&
      !sshDisconnected &&
      !sshRefusal &&
      details?.status === 'error' &&
      Boolean(probeError)
  }
}

export function useRuntimeServerRowState(
  environment: PublicKnownRuntimeEnvironment,
  details: RuntimeHostDetails | undefined,
  managedStatusError: string | null
): RuntimeServerRowState {
  const t = useTranslate()
  const runtimeStatusEntry = useRuntimeHostStatusSelector(environment.id, selectEntry)
  const sshTargetId = isWebClientLocation()
    ? null
    : (getRuntimeSshAccess(environment)?.sshTargetId ?? null)
  const sshStatus = useAppStoreKeyWhen(
    sshTargetId !== null,
    'sshConnectionStates',
    (states) => (sshTargetId === null ? undefined : states.get(sshTargetId)?.status),
    undefined
  )
  // Share the host verdict across Settings surfaces: an unverifiable probe can leave transport connected, so raw entry.status would offer Connect while repository setup still reports reachability.
  const entryReachable =
    runtimeStatusEntry !== undefined &&
    isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(runtimeStatusEntry))
  const effectiveDetails: RuntimeHostDetails | undefined = runtimeStatusEntry
    ? {
        ...(details ?? {
          status: entryReachable ? 'ready' : 'error',
          runtimeStatus: null,
          compatibility: null,
          error: null
        }),
        status: entryReachable ? 'ready' : 'error',
        runtimeStatus: runtimeStatusEntry.status,
        compatibility: runtimeStatusEntry.status
          ? evaluateHostDetails(runtimeStatusEntry.status)
          : null,
        remoteControl:
          runtimeStatusEntry.remoteControl ?? runtimeStatusEntry.status?.remoteControl ?? null
      }
    : details
  const snapshot = runtimeStatusEntry?.snapshot
  const accessRevoked =
    snapshot?.verification === 'blocked' &&
    !snapshot.retired &&
    snapshot.blockedReason === 'access-revoked'
  const repairRoute = runtimePairingRepairRoute(environment)
  const connectionState =
    details?.status === 'loading' && !runtimeStatusEntry?.status
      ? 'checking'
      : getRuntimeServerConnectionState(effectiveDetails)
  const isReachable = isConnectedRuntimeHostState(connectionState)
  // Keep last verified descriptors across lost probes; latest status alone can be absent.
  const descriptorStatus = lastVerifiedRuntimeStatus(runtimeStatusEntry)
  const hostDisplay = resolveHostDisplay({
    name: environment.name,
    machineName: descriptorStatus?.machineName,
    platform: descriptorStatus?.hostPlatform
  })
  const serverReplaced =
    snapshot?.verification === 'blocked' &&
    !snapshot.retired &&
    snapshot.blockedReason === 'server-replaced'
  const compatibilityBlocked =
    !accessRevoked && !serverReplaced && effectiveDetails?.compatibility?.kind === 'blocked'
  const sshDisconnect = classifySshDisconnect(
    sshTargetId,
    sshStatus,
    runtimeStatusEntry,
    connectionState,
    effectiveDetails,
    managedStatusError
  )
  return {
    effectiveDetails,
    connectionState,
    isReachable,
    accessRevoked,
    repairRoute,
    sshDisconnected: sshDisconnect.sshDisconnected,
    managedStatusError: sshDisconnect.managedStatusError,
    problem: accessRevoked
      ? getRevokedDescription(environment.name, repairRoute, t)
      : serverReplaced
        ? t(
            'auto.components.settings.RuntimeEnvironmentsPane.serverReplaced',
            '{{value0}} is not the Orca server this computer paired with: Orca connects to the host as a different SSH user, or its server was reinstalled. Open the ⋯ menu here and choose Forget…, then connect the SSH host to pair with its current server.',
            { value0: environment.name }
          )
        : sshDisconnect.showProbeError
          ? getHostDetailsDescription(effectiveDetails, t)
          : null,
    probeFailed: sshDisconnect.probeFailed,
    compatibilityBlocked,
    serverReplaced,
    descriptorStatus,
    hostDescriptorText: hostDisplay.descriptorLine,
    title: hostDisplay.title
  }
}

function getRevokedDescription(
  name: string,
  repairRoute: RuntimePairingRepairRoute,
  t: Translate = translate
): string {
  if (repairRoute === 'ssh') {
    // Managed SSH pairing normally happens automatically; reaching this error means it failed.
    return t(
      'auto.components.settings.RuntimeEnvironmentsPane.managedAccessRevoked',
      "{{value0}} no longer accepts this computer, and Orca couldn't pair with it again over SSH. Connect to try again.",
      { value0: name }
    )
  }
  if (repairRoute === 'connect') {
    return t(
      'auto.components.settings.RuntimeEnvironmentsPane.connectAccessRevoked',
      '{{value0}} no longer accepts this computer. Connect to try again.',
      { value0: name }
    )
  }
  return t(
    'auto.components.settings.RuntimeEnvironmentsPane.accessRevoked',
    '{{value0}} no longer accepts this computer. Re-pair it with a new access link.',
    { value0: name }
  )
}
