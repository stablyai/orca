import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { ManagedRuntime } from '../../node-runtime/managed-runtime-release'
import { supportsSupervisedProviderChildLocation } from '../../provider-process/supervised-provider-child-location'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { probeLocalPid, type AcpLocalPidProbe } from '../timeline/acp-local-pid-probe'

export type AcpStructuredLocationSpec = {
  agent?: string
  managedRuntime?: Pick<ManagedRuntime, 'pin'>
  hostBackend?: object
}

export function supportsAcpStructuredLocation(
  spec: AcpStructuredLocationSpec,
  location: AgentSessionExecutionLocation,
  hasWindowsProcessStartTimeProof?: () => boolean
): boolean {
  return (
    (spec.agent !== 'gemini-app' ||
      (process.platform === 'darwin' && process.type === 'browser')) &&
    supportsSupervisedProviderChildLocation(location, hasWindowsProcessStartTimeProof) &&
    // Without a release Orca can install here, only the host's own program can serve the chat.
    (!spec.managedRuntime || spec.managedRuntime.pin() !== null || spec.hostBackend !== undefined)
  )
}

/** Enable local OS PID probing only for wake-settled dialects running in this host's PID namespace. */
export function acpLocalPidProbe(
  dialect: Pick<AcpDialect, 'wakeSettlesBackgroundTasks'>,
  location?: Pick<AgentSessionExecutionLocation, 'executionHostId' | 'wslDistro'>
): AcpLocalPidProbe | undefined {
  return dialect.wakeSettlesBackgroundTasks &&
    location?.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    location.wslDistro === null
    ? probeLocalPid
    : undefined
}
