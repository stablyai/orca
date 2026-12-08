import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runtimeCompatibilityChecks } from '../../rpc/compatibility/runtime-compatibility-cache'

/** Launch facts from the host's own status, without claiming ownership of a relayed runtime. */
export function readRuntimeHostLaunchFacts(
  statuses: RuntimeStatuses,
  environmentId: string
): Pick<RuntimeStatus, 'hostPlatform' | 'terminalWindowsShell' | 'gitBashAvailable'> | null {
  const entry = runtimeHostStatusEntry(statuses, environmentId)
  // Relayed WSL hosts have no paired status row; their own status.get probe still reports the OS.
  const status =
    !entry && parseRelayedWslHostEnvironmentId(environmentId)
      ? runtimeCompatibilityChecks.get(environmentId)?.status
      : lastVerifiedRuntimeStatus(entry)
  return status
    ? {
        hostPlatform: status.hostPlatform,
        terminalWindowsShell: status.terminalWindowsShell,
        gitBashAvailable: status.gitBashAvailable
      }
    : null
}
