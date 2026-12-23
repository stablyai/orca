import { probeAgentSessionProcessIdentity } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { ProviderChild } from './provider-child'
import { providerProcessStartTimeMs } from './provider-process-row-read'

/** The kernel can hold an exiting CLI unreaped forever, so its exit event may never come. */
export async function providerWriterExitObserved(
  child: ProviderChild,
  platform: NodeJS.Platform
): Promise<boolean> {
  const leader = child.ownership?.identity.leader
  if (!leader) {
    return false
  }
  const processStartTimeMs = providerProcessStartTimeMs(leader)
  if (processStartTimeMs === undefined) {
    return false
  }
  const probe = await probeAgentSessionProcessIdentity({
    identity: {
      hostId: LOCAL_EXECUTION_HOST_ID,
      pid: leader.pid,
      processStartTimeMs,
      spawnToken: ''
    },
    deps: { platform }
  })
  return probe.outcome === 'exit-observed'
}
