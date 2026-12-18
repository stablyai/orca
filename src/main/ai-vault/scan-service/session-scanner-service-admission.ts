import type {
  AiVaultServiceLane,
  AiVaultServiceOperation
} from './session-scanner-service-protocol'

export const AI_VAULT_SERVICE_MAX_CALLS = 16
// Reserve shared admission headroom so bursts of reference reads cannot starve unrelated AI Vault work.
export const AI_VAULT_SERVICE_MAX_CONVERSATION_READ_CALLS = 4

export function createAiVaultServiceLanes(): Record<AiVaultServiceLane, Promise<void>> {
  return {
    cache: Promise.resolve(),
    interactive: Promise.resolve(),
    conversationRead: Promise.resolve()
  }
}

export function aiVaultServiceAdmissionMessage(
  lane: AiVaultServiceLane,
  totalPending: number,
  pendingConversationReads: number
): string | null {
  if (
    lane === 'conversationRead' &&
    pendingConversationReads >= AI_VAULT_SERVICE_MAX_CONVERSATION_READ_CALLS
  ) {
    return 'Too many conversation reference reads are already running.'
  }
  return totalPending >= AI_VAULT_SERVICE_MAX_CALLS ? 'AI Vault service queue is full.' : null
}

export function aiVaultServiceClientAdmissionError(
  operation: AiVaultServiceOperation,
  active: ReadonlyMap<AiVaultServiceLane, { lane: AiVaultServiceLane }>,
  queue: readonly { lane: AiVaultServiceLane }[]
): Error | null {
  const lane: AiVaultServiceLane =
    operation === 'conversationRead'
      ? 'conversationRead'
      : operation === 'scan' || operation === 'titles'
        ? 'cache'
        : 'interactive'
  const pendingConversationReads =
    (active.has('conversationRead') ? 1 : 0) +
    queue.filter((call) => call.lane === 'conversationRead').length
  const message = aiVaultServiceAdmissionMessage(
    lane,
    queue.length + active.size,
    pendingConversationReads
  )
  return message ? new Error(message) : null
}
