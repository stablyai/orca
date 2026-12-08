// Resolves peer-agent caller context, runs policy + human confirmation checks, and builds the
// peer-originated message body (from: AgentMessageSource + trust-boundary envelope).

import {
  AGENT_PEER_REFUSAL_CODES,
  evaluateAgentPeerMessage,
  formatPeerAgentEnvelope
} from '../../../shared/agent-conversations/agent-peer-guard-policy'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../shared/agent-session/identity/orca-session-address-prefix'
import {
  agentMessageSenderName,
  type AgentMessageSource
} from '../../../shared/agent-session/journal/agent-session-message-source'
import { AGENT_TYPE_MAX_LENGTH } from '../../../shared/agent-status/contracts/agent-status-field-normalization'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { RpcContext } from '../rpc/core'
import { canonicalOrcaSessionId } from '../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { AgentSessionRecordReader } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { lookupOrcaAgentSession } from '../orchestration/mailbox/routing/structured-session-mail-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'
import {
  isPeerMessageRateExceeded,
  recordPeerMessageDelivery,
  requestAgentPeerApproval
} from './agent-peer-approval'

export type ResolvedPeerCaller = Readonly<{
  senderKey: string
  senderSessionId: string | null
  senderLabel: string
  senderAddress: string
  senderWorkspaceId: string | null
  senderPermissionMode: string | null
  unverifiedCaller?: boolean
  from: AgentMessageSource
}>

function projectKeyOf(workspaceId: string | null | undefined): string | null {
  if (!workspaceId) {
    return null
  }
  const separator = workspaceId.indexOf('::')
  return separator > 0 ? workspaceId.slice(0, separator) : workspaceId
}

/** Detects whether an RPC call originated from an Orca agent chat, terminal pane, or paired agent.
 *  An Orca terminal pane cannot reliably separate a person from an agent running in that pane, so
 *  pane-scoped callers stay on the peer guard path; external `local-cli` calls without Orca pane
 *  or session identity go to `enforceLocalCliPeerSafetyGuard`. */
export function resolvePeerCaller(
  ctx: RpcContext,
  store: AgentSessionRecordReader
): ResolvedPeerCaller | null {
  const evidence = ctx.orchestrationCompatibilityEvidence
  const rawSessionId = evidence?.agentSessionId?.trim() || null
  const terminalHandle = evidence?.terminalHandle?.trim() || null
  const paneKey = evidence?.paneKey?.trim() || null
  const isPairedAgent = ctx.caller?.kind === 'paired-device' && ctx.caller.agent === true

  if (!rawSessionId && !terminalHandle && !paneKey && !isPairedAgent) {
    return null
  }

  if (rawSessionId) {
    const lookedUp = lookupOrcaAgentSession(store, rawSessionId)
    const senderRecord = lookedUp?.kind === 'found' ? lookedUp.record : null
    const canonicalId =
      senderRecord && isOrcaSessionId(senderRecord.sessionId)
        ? canonicalOrcaSessionId(senderRecord.sessionId, store)
        : isOrcaSessionId(rawSessionId)
          ? canonicalOrcaSessionId(rawSessionId, store)
          : null
    const senderAddress = canonicalId
      ? `${ORCA_SESSION_ADDRESS_PREFIX}${canonicalId}`
      : `${ORCA_SESSION_ADDRESS_PREFIX}${rawSessionId}`
    const senderLabel =
      senderRecord?.conversationName?.trim() ||
      (senderRecord?.provider ? `${senderRecord.provider} chat` : 'Agent chat')
    const agent = senderRecord?.provider?.trim().slice(0, AGENT_TYPE_MAX_LENGTH) || undefined
    return {
      senderKey: senderAddress,
      senderSessionId: canonicalId ?? rawSessionId,
      senderLabel,
      senderAddress,
      senderWorkspaceId: senderRecord?.location.workspaceId ?? null,
      senderPermissionMode: senderRecord?.permissionMode ?? null,
      from: {
        kind: 'agent',
        senders: [
          {
            party: {
              address: senderAddress,
              terminalHandle: terminalHandle ?? null,
              orcaSessionId: canonicalId
            },
            name: agentMessageSenderName(senderLabel),
            ...(agent ? { agent } : {})
          }
        ],
        orchestration: null
      }
    }
  }

  if (terminalHandle || paneKey) {
    const address = terminalHandle ?? paneKey ?? 'terminal-pane'
    const senderLabel = terminalHandle ? 'Terminal agent' : 'Terminal pane'
    let terminalWorktreeId: string | null = null
    try {
      terminalWorktreeId =
        (terminalHandle ? ctx.runtime.getTerminalWorktreeIdForHandle(terminalHandle) : null) ??
        (paneKey ? ctx.runtime.getTerminalWorktreeIdForPaneKey(paneKey) : null)
    } catch {
      terminalWorktreeId = null
    }
    return {
      senderKey: address,
      senderSessionId: null,
      senderLabel,
      senderAddress: address,
      senderWorkspaceId: terminalWorktreeId,
      senderPermissionMode: null,
      from: {
        kind: 'agent',
        senders: [
          {
            party: {
              address,
              terminalHandle: terminalHandle ?? null,
              orcaSessionId: null
            },
            name: agentMessageSenderName(senderLabel)
          }
        ],
        orchestration: null
      }
    }
  }

  const deviceId = ctx.caller?.kind === 'paired-device' ? ctx.caller.deviceId : 'paired'
  const address = `paired:${deviceId}`
  const senderLabel = `Paired agent (${deviceId})`
  return {
    senderKey: address,
    senderSessionId: null,
    senderLabel,
    senderAddress: address,
    senderWorkspaceId: null,
    senderPermissionMode: null,
    from: {
      kind: 'agent',
      senders: [
        {
          party: {
            address,
            terminalHandle: null,
            orcaSessionId: null
          },
          name: agentMessageSenderName(senderLabel),
          host: deviceId
        }
      ],
      orchestration: null
    }
  }
}

export type PeerSendGuardOutcome = Readonly<{
  text: string
  from: AgentMessageSource
  senderKey: string
  targetOrcaSessionId: string
}>

export async function enforceAgentPeerSendGuard(input: {
  caller: ResolvedPeerCaller
  targetOrcaSessionId: string
  targetRecord: AgentSessionConversationView
  text: string
  steerNow?: boolean
  skipApprovalCheck?: boolean
}): Promise<PeerSendGuardOutcome> {
  const { caller, targetOrcaSessionId, targetRecord, text, steerNow, skipApprovalCheck } = input
  const rateLimitExceeded = !skipApprovalCheck
    ? isPeerMessageRateExceeded(caller.senderKey, targetOrcaSessionId)
    : false

  const decision = evaluateAgentPeerMessage({
    text,
    senderSessionId: caller.senderSessionId,
    targetSessionId: targetOrcaSessionId,
    senderPermissionMode: caller.senderPermissionMode,
    targetPermissionMode: targetRecord.permissionMode ?? null,
    senderProjectKey: projectKeyOf(caller.senderWorkspaceId),
    targetProjectKey: projectKeyOf(targetRecord.location.workspaceId),
    steerNow,
    rateLimitExceeded,
    unverifiedCaller: caller.unverifiedCaller
  })

  if (decision.kind === 'block') {
    throw new AgentConversationRefusal(
      decision.code,
      `Blocked agent-to-agent message: ${decision.reasons.join('; ')}. Nothing was sent.`
    )
  }

  if (decision.kind === 'require_approval' && !skipApprovalCheck) {
    const targetLabel =
      targetRecord.conversationName?.trim() || `${targetRecord.provider || 'Agent'} chat`
    const approval = await requestAgentPeerApproval({
      senderLabel: caller.senderLabel,
      senderAddress: caller.senderAddress,
      senderWorkspace: caller.senderWorkspaceId,
      targetLabel,
      targetAddress: `${ORCA_SESSION_ADDRESS_PREFIX}${targetOrcaSessionId}`,
      targetWorkspace: targetRecord.location.workspaceId,
      reasons: decision.reasons,
      messagePreview: text
    })
    if (!approval.allowed) {
      if (approval.reason === 'unavailable') {
        throw new AgentConversationRefusal(
          AGENT_PEER_REFUSAL_CODES.approvalUnavailable,
          `This agent-to-agent message requires human approval (${decision.reasons.join('; ')}), but no Orca approval dialog is available on this host. Ask the user directly. Nothing was sent.`
        )
      }
      throw new AgentConversationRefusal(
        AGENT_PEER_REFUSAL_CODES.approvalDenied,
        `The user declined this agent-to-agent message (${decision.reasons.join('; ')}). Nothing was sent.`
      )
    }
  }

  return {
    text: formatPeerAgentEnvelope({
      senderLabel: caller.senderLabel,
      senderAddress: caller.senderAddress,
      senderWorkspace: caller.senderWorkspaceId,
      senderPermissionMode: caller.senderPermissionMode,
      text
    }),
    from: caller.from,
    senderKey: caller.senderKey,
    targetOrcaSessionId
  }
}

export function markPeerSendDelivered(outcome: PeerSendGuardOutcome | null): void {
  if (!outcome) {
    return
  }
  recordPeerMessageDelivery(outcome.senderKey, outcome.targetOrcaSessionId)
}

/** Defense-in-depth for `local-cli` calls without agent env vars (blocks privilege escalation even
 *  if an agent strips `ORCA_AGENT_SESSION_ID`, and prompts on desktop for restricted actions). */
export async function enforceLocalCliPeerSafetyGuard(input: {
  ctx: RpcContext
  targetOrcaSessionId: string
  targetRecord: AgentSessionConversationView
  text: string
  steerNow?: boolean
}): Promise<void> {
  if (input.ctx.caller?.kind !== 'local-cli') {
    return
  }
  const decision = evaluateAgentPeerMessage({
    text: input.text,
    senderSessionId: null,
    targetSessionId: input.targetOrcaSessionId,
    senderPermissionMode: null,
    targetPermissionMode: input.targetRecord.permissionMode ?? null,
    steerNow: input.steerNow
  })
  if (decision.kind === 'block') {
    throw new AgentConversationRefusal(
      decision.code,
      `Blocked message: ${decision.reasons.join('; ')}. Nothing was sent.`
    )
  }
  if (decision.kind === 'require_approval') {
    const targetLabel =
      input.targetRecord.conversationName?.trim() ||
      `${input.targetRecord.provider || 'Agent'} chat`
    const approval = await requestAgentPeerApproval({
      senderLabel: 'Local CLI caller',
      senderAddress: 'local-cli',
      targetLabel,
      targetAddress: `${ORCA_SESSION_ADDRESS_PREFIX}${input.targetOrcaSessionId}`,
      targetWorkspace: input.targetRecord.location.workspaceId,
      reasons: decision.reasons,
      messagePreview: input.text
    })
    if (!approval.allowed) {
      if (approval.reason === 'unavailable') {
        throw new AgentConversationRefusal(
          AGENT_PEER_REFUSAL_CODES.approvalUnavailable,
          `This CLI message requires human approval (${decision.reasons.join('; ')}), but no Orca approval dialog is available on this host. Ask the user directly. Nothing was sent.`
        )
      }
      throw new AgentConversationRefusal(
        AGENT_PEER_REFUSAL_CODES.approvalDenied,
        `The user declined this CLI message (${decision.reasons.join('; ')}). Nothing was sent.`
      )
    }
  }
}
