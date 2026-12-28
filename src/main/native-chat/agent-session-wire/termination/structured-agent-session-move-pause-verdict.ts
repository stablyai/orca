/**
 * Whether a project move may pause a chat whose stop was not proven. Its recorded process decides
 * when there is one. Otherwise a claim an earlier app run gave up is enough: this run starts nothing
 * for it, and a leftover agent there could already be joined by a new one on the next message.
 */
import type { AgentSessionMovePauseRefusal } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep'
import { agentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import {
  agentSessionLeaseMayBeHeld,
  isProvenAliveProbe,
  isProvenDeadProbe
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { nextAgentSessionFence } from '../../../../shared/agent-session/lifecycle/leases/agent-session-next-fence'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionConversations } from '../host/structured-agent-session-conversations'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionHostRuntimeState } from '../host/structured-agent-session-host-runtime-state'

export type StructuredAgentSessionMovePauseVerdict =
  | { paused: true; proven: boolean }
  | { paused: false; refusal: AgentSessionMovePauseRefusal }

const refuse = (refusal: AgentSessionMovePauseRefusal): StructuredAgentSessionMovePauseVerdict => ({
  paused: false,
  refusal
})

/** Judged in the chat's session lane, so nothing starts for it meanwhile. */
export async function judgeStructuredAgentSessionMovePause(
  host: {
    store: Pick<StructuredAgentSessionHostDeps['store'], 'getRecord' | 'replacedRuntime'>
    adapter: Pick<StructuredAgentSessionHostDeps['adapter'], 'hasOwnedAcquisition'>
    sessions: StructuredAgentSessionConversations
    starting: (sessionId: string) => boolean
    probeRecord: StructuredAgentSessionHostRuntimeState['probeRecord']
  },
  sessionId: string
): Promise<StructuredAgentSessionMovePauseVerdict> {
  const record = host.store.getRecord(sessionId)
  if (!record) {
    return refuse('chat_unreadable')
  }
  if (
    host.sessions.get(sessionId)?.child ||
    host.starting(sessionId) ||
    host.adapter.hasOwnedAcquisition?.(sessionId) === true
  ) {
    return refuse('chat_running')
  }
  const { lease } = record
  const relayed = lease.ownerProcess ? null : relayedRun(record)
  if (relayed) {
    const ownerProcess = relayed.agent
    const probe = await host.probeRecord({ ...record, lease: { ...lease, ownerProcess } })
    if (!isProvenDeadProbe(probe)) {
      return refuse(isProvenAliveProbe(probe) ? 'chat_running' : 'chat_unverifiable')
    }
  }
  if (agentSessionLeaseMayBeHeld(lease)) {
    const probe = await host.probeRecord(record)
    if (isProvenDeadProbe(probe) || probe.outcome === 'reservation-unused') {
      return { paused: true, proven: true }
    }
    return refuse(isProvenAliveProbe(probe) ? 'chat_running' : 'chat_unverifiable')
  }
  // The gone agent settles its own run's claim, never one taken after it.
  if (
    relayed &&
    lease.runtimeFence === nextAgentSessionFence({ ...lease, runtimeFence: relayed.fence })
  ) {
    return { paused: true, proven: true }
  }
  // Every release without proof moves the fence, so an unmoved one was given up before this run.
  return host.store.replacedRuntime(sessionId)?.fence === lease.runtimeFence
    ? { paused: true, proven: false }
    : refuse('chat_released_this_run')
}

/** The terminal host can keep this run's agent going after its claim is given up. */
function relayedRun(record: AgentSessionRecord) {
  const placement = agentSessionRunPlacement(record)
  return placement?.kind === 'relayed' && !placement.rootExited ? placement : null
}
