import type { AgentHookEventPayload } from '../listener-event'
import {
  isSameAgentProcess,
  type AgentProcessPresence
} from '../../agent-status/process/agent-process-presence'
import { hasSeparateHookSessionAdmission } from '../pane-provider-session'
import {
  extractAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../agent-session/lifecycle/agent-session-resume'
import type { HookProcessVerdict } from './hook-process-root-evidence'

type HookSender = AgentProcessPresence['process']

/** A fallback was recorded without proof; once this host proves its process is not the pane's own
 *  job it keeps the status and loses the process. A relay withdrawing its own fallback forwards
 *  the process-less association it kept, which this host mirrors. */
export function withdrawsFallback(
  incoming: AgentHookEventPayload,
  prior: AgentProcessPresence | undefined,
  rootVerdict: HookProcessVerdict | undefined
): boolean {
  if (!prior?.fallback || prior.ended || !prior.process) {
    return false
  }
  const sender = incoming.agentPresence?.process
  if (sender) {
    return (
      isSameAgentProcess(prior.process, sender) &&
      (rootVerdict === 'nested' || rootVerdict === 'competing' || rootVerdict === 'unattached')
    )
  }
  return (
    incoming.agentPresence?.ended !== true &&
    Boolean(incoming.connectionId) &&
    incoming.agentPresence?.agent === prior.agent
  )
}

/** The association that still stands once this event's evidence is weighed against it. */
export function standingAssociation(
  prior: AgentProcessPresence | undefined,
  { acquired, withdrawn }: { acquired: boolean; withdrawn: boolean }
): AgentProcessPresence | undefined {
  if (acquired) {
    return undefined
  }
  return withdrawn && prior
    ? { agent: prior.agent, ...(prior.session ? { session: prior.session } : {}) }
    : prior
}

/** A process-less owner of a scoped-session agent takes the session its own event names. */
export function adoptsEventSession(
  recorded: AgentProcessPresence,
  event: AgentHookEventPayload
): boolean {
  return (
    hasSeparateHookSessionAdmission(recorded.agent) &&
    !recorded.ended &&
    !recorded.process &&
    recorded.agent === event.payload.agentType
  )
}

/** Whether nothing proves the sender is the pane's own agent, including that it is already recorded. */
export function isUnprovenSender(
  sender: HookSender,
  recorded: AgentProcessPresence | undefined,
  rootVerdict: HookProcessVerdict | undefined
): boolean {
  const lacksProof =
    rootVerdict === 'unknown' ||
    rootVerdict === 'unattached' ||
    (rootVerdict === undefined && sender?.platform === 'win32')
  return (
    lacksProof && !(recorded?.process && sender && isSameAgentProcess(recorded.process, sender))
  )
}

/** Unproven evidence records nothing over an association; into an empty slot a generic unknown
 *  keeps main's captured process as a fallback, while an unverified tmux session stays status-only. */
export function withoutProvenProcess<T extends AgentHookEventPayload>(
  event: T,
  sender: HookSender,
  rootVerdict: HookProcessVerdict | undefined,
  paneIsOwned: boolean
): T {
  const keepsFallback =
    rootVerdict === 'unknown' &&
    !paneIsOwned &&
    sender?.platform !== 'win32' &&
    event.agentPresence?.process
  return {
    ...event,
    agentPresence:
      keepsFallback && event.agentPresence
        ? { ...event.agentPresence, fallback: true as const }
        : undefined
  }
}

/** The pane's proven root exiting ends the same agent's unproven or fallback record it could never
 *  prove; only its own exit retires it, once, without first naming it a live owner. */
export function retiresUnprovenRecord(
  recorded: AgentProcessPresence | undefined,
  incoming: AgentHookEventPayload
): recorded is AgentProcessPresence {
  return (
    recorded !== undefined &&
    !recorded.ended &&
    (!recorded.process || recorded.fallback === true) &&
    recorded.agent === incoming.agentPresence?.agent
  )
}

/** The provider session of an owner that came back to its own scoped session. */
export function readReturningSession(
  owner: AgentProcessPresence | undefined,
  scopedSource: 'hermes' | 'antigravity' | undefined,
  incoming: AgentHookEventPayload,
  statusAdmissionSession: string | undefined
): AgentProviderSessionMetadata | undefined {
  if (
    !scopedSource ||
    !owner?.session ||
    owner.ended ||
    owner.agent !== incoming.payload.agentType ||
    owner.session !== statusAdmissionSession
  ) {
    return undefined
  }
  const sender = incoming.agentPresence?.process
  if (owner.process && !(sender && isSameAgentProcess(owner.process, sender))) {
    return undefined
  }
  return (
    extractAgentProviderSession(scopedSource, {
      session_id: owner.session,
      conversationId: owner.session
    }) ?? undefined
  )
}
