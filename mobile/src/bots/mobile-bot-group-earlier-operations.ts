import type { EarlierOperationsResult } from '../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import { callAgentSession } from '../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { BotGroupJournalLookup } from '../../../src/shared/bots/bot-group'

// Keep the client read budget local rather than importing host-only schema initializers.
const EARLIER_OPERATIONS_BATCH_SIZE = 128

export function mobileBotGroupPagingRequest(
  operationIds: readonly string[],
  journal: BotGroupJournalLookup & ((id: string) => readonly unknown[]),
  holdsQueuedMessage: (id: string) => boolean
): { admitted: boolean; missingKey: string } {
  let admitted = false
  const missing: string[] = []
  for (const id of operationIds) {
    if (journal(id).length > 0 || holdsQueuedMessage(id)) {
      continue
    }
    const { submission } = journal.readOperation(id)
    if (submission?.dispatchState === 'accepted') {
      admitted = true
    } else if (submission === undefined) {
      missing.push(id)
    }
  }
  return { admitted, missingKey: missing.join('\n') }
}

export function loadEarlierMobileBotGroupOperation(args: {
  client: RpcClient
  sessionId: string
  admitted: boolean
  missingKey: string
  beforeSequence: number | undefined
  epoch: string | null
  enabled: boolean
  loadEarlier: () => void
}): (() => void) | undefined {
  if (!args.enabled) {
    return
  }
  if (args.admitted) {
    args.loadEarlier()
    return
  }
  if (args.beforeSequence === undefined || !args.missingKey) {
    return
  }
  let current = true
  void hasEarlierMobileBotGroupOperation({
    ...args,
    beforeSequence: args.beforeSequence,
    operationIds: args.missingKey.split('\n'),
    isCurrent: () => current
  })
    .then((found) => {
      if (current && found) {
        args.loadEarlier()
      }
    })
    // Unsupported hosts and failed lookups cannot establish that older rows exist.
    .catch(() => {})
  return () => {
    current = false
  }
}

async function hasEarlierMobileBotGroupOperation(args: {
  client: RpcClient
  sessionId: string
  operationIds: readonly string[]
  beforeSequence: number
  epoch: string | null
  isCurrent: () => boolean
}): Promise<boolean> {
  for (let offset = 0; offset < args.operationIds.length; offset += EARLIER_OPERATIONS_BATCH_SIZE) {
    if (!args.isCurrent()) {
      return false
    }
    const result = await callAgentSession<EarlierOperationsResult>(
      args.client,
      'agentSession.earlierOperations',
      {
        sessionId: args.sessionId,
        operationIds: args.operationIds.slice(offset, offset + EARLIER_OPERATIONS_BATCH_SIZE),
        beforeSequence: args.beforeSequence,
        ...(args.epoch ? { epoch: args.epoch } : {})
      }
    )
    if (!args.isCurrent()) {
      return false
    }
    const sequence = result?.earliestSequence
    if (
      typeof sequence === 'number' &&
      Number.isSafeInteger(sequence) &&
      sequence > 0 &&
      sequence < args.beforeSequence
    ) {
      return true
    }
  }
  return false
}
