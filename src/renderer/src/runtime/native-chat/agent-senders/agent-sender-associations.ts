import type { AppState } from '@/store/types'
import type { AgentMessageSender } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import {
  resolveAgentSenderAssociation,
  type AgentSenderResolution as SharedAgentSenderResolution
} from '../../../../../shared/orchestration/mailbox/agent-sender-resolution'
import { readAgentSender, type LocatedAgentSender } from './agent-sender-index'

/** Where a card's sender runs on its host now, before the saved-kind check the card layer adds. */
export type AgentSenderResolution = SharedAgentSenderResolution<LocatedAgentSender>

/** Undefined publication is old-host compatibility; the first identity the host proves selects
 *  the one target, and an ambiguous one never falls through to another. */
export function resolveAgentMessageSender(
  state: AppState,
  host: string,
  sender: AgentMessageSender,
  dispatchId?: string
): AgentSenderResolution {
  return resolveAgentSenderAssociation(
    hasAgentSenderPublication(state, host),
    (identity) => readAgentSender(state, host, identity),
    sender,
    dispatchId
  )
}

/** Undefined publication is old-host compatibility; an authoritative miss never falls back. */
export function hasAgentSenderPublication(state: AppState, host: string): boolean {
  return Boolean(state.agentSenderPublicationsByHost?.[host])
}

export function selectAgentSenderAssociation(
  state: AppState,
  host: string,
  sender: AgentMessageSender,
  dispatchId?: string
): LocatedAgentSender | undefined {
  const resolution = resolveAgentMessageSender(state, host, sender, dispatchId)
  return resolution.kind === 'located' ? resolution.location : undefined
}
