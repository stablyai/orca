import { terminalOwnerRefusalMessage } from '../../../../shared/agent-session/lifecycle/leases/agent-session-legacy-handoff-lease'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAnyRefusalReason } from '../../../../shared/agent-session/failures/agent-session-refusal-details'
import type { AgentSessionRefusalReference } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'

function ownerDescription(record: AgentSessionRecord): string {
  const owner = record.lease.ownerProcess
  return owner ? `process ${owner.pid} on ${owner.hostId}` : 'a process it never got to record'
}

function latchedMessage(record: AgentSessionRecord): string {
  if (record.lease.claimStatus === 'conflicted') {
    return terminalOwnerRefusalMessage(record.lease)
  }
  return record.lease.ownerProcess
    ? `Kairo cannot prove that ${ownerDescription(record)} — the previous owner of this session — has exited, so it will not start a second agent on the same conversation. Quit that process and reopen this chat.`
    : 'Kairo cannot tell whether an agent started for this session before the app stopped, so it will not start a second one on the same conversation. Quit any leftover agent process for this workspace and reopen this chat.'
}

/** Prefer situation-specific wording when bare ownership/conflict codes would describe the wrong problem. */
const SITUATION_MESSAGES: Partial<Record<AgentSessionAnyRefusalReason, string>> = {
  replaySuperseded: 'A newer start of this chat replaced this one. Try again.',
  leaseMoved: 'This chat changed hands while Kairo was starting it. Try again.',
  spawnIdentityMismatch:
    'The agent that started was not the one Kairo launched, so Kairo did not use it. Try again.',
  identityMismatch:
    'This chat belongs to a different workspace, agent or account. Start a new chat to continue.',
  sessionExists: 'This chat already exists. Open it to continue.',
  tabIdTaken: 'Another chat already uses this tab. Try again.',
  conversationHeldElsewhere:
    'Another chat is already working in this conversation. Open that chat to continue.',
  // Damage is also unreadable; updating alone cannot repair it.
  recordUnreadable:
    "Kairo can't read this chat's saved state. If a newer version of Kairo saved it, update Kairo to open it; otherwise start a new chat."
}

const HELD_IN_TERMINAL_MESSAGE =
  'The agent is already running this conversation in another terminal. Quit it there or close that terminal, then try again.'

/** Return situation-specific reason/text, or null to preserve the caller’s wording. */
export function structuredAgentSessionRefusalMessage(
  emitted: AgentSessionRefusalReference,
  record: AgentSessionRecord | null
): { message: string; reference: AgentSessionRefusalReference } | null {
  const reason = emitted.details?.reason
  const owner = emitted.details && 'owner' in emitted.details ? emitted.details.owner : undefined
  // Only a refusal that names the holding chat is another chat's; without one, a terminal holds it.
  const situational =
    reason === 'conversationHeldElsewhere' && !owner
      ? HELD_IN_TERMINAL_MESSAGE
      : reason
        ? SITUATION_MESSAGES[reason]
        : undefined
  if (situational) {
    return { message: situational, reference: emitted }
  }
  if (!record) {
    return null
  }
  const { code } = emitted
  if (code === 'agent_session_ownership_unknown' || code === 'agent_session_conflict') {
    const message = latchedMessage(record)
    if (record.lease.claimStatus === 'conflicted') {
      return { message, reference: { code, details: { reason: 'claimConflicted' } } }
    }
    return {
      message,
      reference:
        code === 'agent_session_conflict' && reason === 'ownerAlive'
          ? { code, details: { reason: 'ownerAlive' } }
          : { code, details: { reason: 'ownerUnproven' } }
    }
  }
  if (code === 'execution_owner_reconciling') {
    return {
      message:
        'Kairo is still working out who owns this session on this machine. Reopen the chat in a moment.',
      reference: { code, details: { reason: 'hostReconciling' } }
    }
  }
  return null
}
