import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { ProviderDetachedJobs } from '../../../provider-process/provider-detached-jobs'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionIdleConfirmation } from '../providers/structured-agent-session-adapter'

/** Asked at each automatic close; a person's close, a removal or a shutdown never asks. */
export async function readStructuredAgentSessionDetachedJobs(
  deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'readDetachedJobs'>,
  sessionId: string
): Promise<ProviderDetachedJobs> {
  const record = deps.store.getRecord(sessionId)
  const pid = record?.lease.ownerProcess?.pid
  if (pid === undefined || record?.location.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return 'none'
  }
  return (await deps.readDetachedJobs?.(pid)) ?? 'none'
}

/** The agent's own answer, then, unless only that was asked for, whether it left a job running. */
export async function confirmStructuredAgentSessionIdle(
  deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'adapter' | 'readDetachedJobs'>,
  sessionId: string,
  agentOnly = false
): Promise<AgentSessionIdleConfirmation> {
  const answer = (await deps.adapter.confirmIdle?.(sessionId)) ?? 'idle'
  if (answer !== 'idle' || agentOnly) {
    return answer
  }
  const jobs = await readStructuredAgentSessionDetachedJobs(deps, sessionId)
  return jobs === 'none' ? 'idle' : jobs === 'running' ? 'busy' : 'unknown'
}
