// With "WSL distros as hosts" off, Orca makes no automatic first connect to a saved host (a launch's
// focus restore, a background call); the user's own actions still connect a running distro, no boot.
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'

/** A host connected this session behaves as before: it reconnects, resumes and wakes. */
export function wslHostAutoConnectRefused(
  gate: { isEnabled: () => boolean },
  connectedThisSession: boolean,
  automatic: boolean
): boolean {
  return automatic && !connectedThisSession && !gate.isEnabled()
}

/** A focus the user didn't make (a launch restoring its last workspace) is automatic. */
export function wslHostFocusRefused(
  gate: { deps: { isEnabled: () => boolean }; ready: ReadonlyMap<string, number> },
  record: WslHostDeploymentRecord,
  userInitiated: boolean
): boolean {
  const connected = gate.ready.has(wslDistroHolderKey(record.distro))
  return wslHostAutoConnectRefused(gate.deps, connected, !userInitiated)
}
