import type {
  AgentChatCloseReason,
  AgentChatCloseStatus
} from '../../../shared/agent-conversations/agent-chat-close-contracts'
import type { AgentStatusState } from '../../../shared/agent-status/contracts/agent-status-types'

export type ChatCloseFacts = {
  kind: 'chat' | 'terminal'
  open: boolean
  /** Every live status row of the conversation. */
  states: readonly AgentStatusState[]
  /** The caller is the chat itself, as the host verified it. */
  isCaller: boolean
  force: boolean
}

export type ChatCloseVerdict =
  | { status: 'close' }
  | {
      status: Exclude<AgentChatCloseStatus, 'closed' | 'would_close' | 'not_found'>
      reason: AgentChatCloseReason
    }

const BUSY_STATES = ['working', 'blocked', 'waiting'] as const

/** Whether a chat may close now. `force` lifts only the busy and own-chat guards, never the
 *  facts that there is nothing to close or that the id is not a chat. */
export function chatCloseVerdict(facts: ChatCloseFacts): ChatCloseVerdict {
  if (facts.kind !== 'chat') {
    return { status: 'refused', reason: 'not_a_chat' }
  }
  if (!facts.open) {
    return { status: 'skipped', reason: 'not_open' }
  }
  if (facts.force) {
    return { status: 'close' }
  }
  if (facts.isCaller) {
    return { status: 'refused', reason: 'own_chat' }
  }
  const busy = BUSY_STATES.find((state) => facts.states.includes(state))
  return busy ? { status: 'skipped', reason: busy } : { status: 'close' }
}
