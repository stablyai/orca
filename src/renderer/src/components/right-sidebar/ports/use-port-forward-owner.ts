import { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store/index'
import type { WorkspacePort } from '../../../../../shared/workspace/ports/workspace-ports'
import type { PortForwardEntry } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import type { PortForwardDialogState } from './ssh-port-forward-dialog'
import { portForwardKey, portForwardRemoteHost } from './port-forward-remote-host'
import { portForwardOwnerKey, type PortForwardOwner } from './port-forward-owner'

const NO_FORWARDS: readonly PortForwardEntry[] = []

/** Whose connection carries this client's forwards for the panel's ports (a managed server's SSH
 *  host, or a paired server's own connection), and what the panel offers for them. */
export function usePortForwardOwner({
  sshForwardTargetId,
  forwardEnvironmentId,
  setForwardDialog
}: {
  sshForwardTargetId: string | null
  forwardEnvironmentId: string | null
  setForwardDialog: (state: PortForwardDialogState) => void
}): {
  forwardOwner: PortForwardOwner | null
  canForward: boolean
  showForwarded: boolean
  onForwardPort: ((port: WorkspacePort) => void) | undefined
  isPortForwarded: (port: WorkspacePort) => boolean
} {
  const forwardOwner = useMemo<PortForwardOwner | null>(
    () =>
      sshForwardTargetId
        ? { kind: 'ssh', targetId: sshForwardTargetId }
        : forwardEnvironmentId
          ? { kind: 'runtime', environmentId: forwardEnvironmentId }
          : null,
    [forwardEnvironmentId, sshForwardTargetId]
  )
  const forwards = useAppStore((s) =>
    forwardOwner
      ? (s.portForwardsByConnection[portForwardOwnerKey(forwardOwner)] ?? NO_FORWARDS)
      : NO_FORWARDS
  )
  // Older servers have no network.portForward, and web clients can't listen here, so neither offers Forward.
  const serverForwards = useRuntimeEnvironmentCapability(
    window.api.runtimeEnvironments.portForwards ? forwardEnvironmentId : null,
    NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY
  )
  const sshConnected = useAppStore(
    (s) =>
      sshForwardTargetId !== null &&
      s.sshConnectionStates.get(sshForwardTargetId)?.status === 'connected'
  )
  const canForward = forwardOwner?.kind === 'ssh' ? sshConnected : serverForwards
  const showForwarded =
    forwardOwner !== null && (forwardOwner.kind === 'ssh' || serverForwards || forwards.length > 0)
  const forwardedKeys = useMemo(
    () => new Set(forwards.map((entry) => portForwardKey(entry.remoteHost, entry.remotePort))),
    [forwards]
  )
  const handleForwardPort = useCallback(
    (port: WorkspacePort) => {
      if (!forwardOwner) {
        return
      }
      setForwardDialog({
        mode: 'add',
        owner: forwardOwner,
        defaults: {
          remotePort: port.port,
          remoteHost: portForwardRemoteHost(port.connectHost),
          label: port.processName
        }
      })
    },
    [forwardOwner, setForwardDialog]
  )
  const isPortForwarded = useCallback(
    (port: WorkspacePort) => forwardedKeys.has(portForwardKey(port.connectHost, port.port)),
    [forwardedKeys]
  )
  return {
    forwardOwner,
    canForward,
    showForwarded,
    onForwardPort: canForward ? handleForwardPort : undefined,
    isPortForwarded
  }
}
