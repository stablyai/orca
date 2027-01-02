import type { RemoteRuntimeSharedControlConnectionOptions } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-types'
import type { RuntimeCapability } from '../../../../shared/remote-runtime/protocol/protocol-version'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { sharedHostKey } from '../../../../shared/remote-runtime/pairing/shared-host-keys'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import { isRuntimeEnvironmentCapabilityPaused } from './runtime-environment-capability-evidence'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'
import { handleSharedControlRefusal } from '../pairing/runtime-environment-pairing-refusal-registry'
import { traceSharedControlSocketClose } from '../status/runtime-environment-control-socket-close-trace'
import { prepareRecipeVmServerSleepCheck } from '../../../ephemeral-vm/recipe-vm-asleep'
import { isWslOrcadEnvironmentId } from '#shared/remote-runtime/wsl-hosts/wsl-host-environment-id'
import {
  isWslHostIdleStopped,
  noteWslHostIdleStop
} from '../../../wsl/host-lifecycle/wsl-host-idle-stop'
import { createDesktopSharedControlRequestHandler } from '../requests/desktop-staged-reply-policy'

type SshTunnelPreparation = (environmentId: string) => Promise<void>
let prepareSshTunnel: SshTunnelPreparation = async () => {}

/** Registered by the desktop so control sockets stay independent of SSH tunnel imports. */
export function setSharedControlSshTunnelPreparation(prepare: SshTunnelPreparation): void {
  prepareSshTunnel = prepare
}

/** When a shared control socket may reconnect, who answers a refused token, and where closes go. */
export function sharedControlEnvironmentPolicy(
  environmentId: string,
  pairingKey: string
): Pick<
  RemoteRuntimeSharedControlConnectionOptions,
  | 'clientCapabilities'
  | 'handleRequest'
  | 'isManuallyDisconnected'
  | 'isCapabilityPaused'
  | 'isIdleStopped'
  | 'onIdleStop'
  | 'prepareSleepCheck'
  | 'prepareTransport'
  | 'onAuthenticationRejected'
  | 'onSocketClosed'
> {
  return {
    clientCapabilities: desktopRuntimeClientCapabilities(environmentId),
    handleRequest: createDesktopSharedControlRequestHandler(),
    isManuallyDisconnected: () => isRuntimeEnvironmentManuallyDisconnected(environmentId),
    isCapabilityPaused: () => isRuntimeEnvironmentCapabilityPaused(environmentId),
    // Only a WSL host has a wake for its hold; any other server's idle-stop close is a plain close.
    ...(isWslOrcadEnvironmentId(environmentId)
      ? {
          isIdleStopped: () => isWslHostIdleStopped(environmentId),
          onIdleStop: (terminalsGone) => noteWslHostIdleStop(environmentId, terminalsGone)
        }
      : {}),
    prepareSleepCheck: () => prepareRecipeVmServerSleepCheck(environmentId),
    prepareTransport: () => prepareSshTunnel(environmentId),
    onAuthenticationRejected: () => handleSharedControlRefusal(environmentId, pairingKey),
    onSocketClosed: (record) => traceSharedControlSocketClose(environmentId, record)
  }
}

/**
 * Only a WSL host's sockets are passive, since only WSL wakes a host that idled out under an open
 * desktop; their ordinary requests still count as use. An SSH host stays held up by an open
 * desktop, as before (#46567). An older orcad ignores the unknown capability and stays held.
 * A shared agent's host is told this Orca works in the agent's workspaces: its home is the host's
 * own, which a chats-only teammate could not list.
 */
export function desktopRuntimeClientCapabilities(
  environmentId: string
): readonly RuntimeCapability[] {
  if (sharedHostKey(environmentId)) {
    return [...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES, BOTS_SHARE_WORKSPACES_CAPABILITY]
  }
  return isWslOrcadEnvironmentId(environmentId)
    ? [...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES, IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY]
    : ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
}

/** Request and one-shot transports only add workspace sharing for shared hosts, leaving other hosts unchanged. */
export function desktopRequestClientCapabilities(
  environmentId: string
): readonly RuntimeCapability[] {
  return sharedHostKey(environmentId)
    ? [...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES, BOTS_SHARE_WORKSPACES_CAPABILITY]
    : ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
}
