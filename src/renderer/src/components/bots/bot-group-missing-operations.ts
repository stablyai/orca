import type { BotGroupJournalLookup } from '../../../../shared/bots/bot-group'
import {
  classifyMissingBotGroupOperations,
  createBotGroupPagingTracker,
  EMPTY_BOT_GROUP_MISSING_OPERATIONS,
  MAX_EARLIER_OPERATIONS_QUERY,
  queryEarliestBotGroupEarlierOperation,
  resetBotGroupPagingTracker,
  type BotGroupEarlierOperation,
  type BotGroupMissingOperations,
  type BotGroupPagingTracker
} from '../../../../shared/bots/bot-group-missing-operations'
import type { EarlierOperationsResult } from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { StructuredAgentSessionLoadOlder } from '../native-chat/session/structured/read/structured-agent-session-read-owner-contract'

export {
  classifyMissingBotGroupOperations,
  createBotGroupPagingTracker,
  EMPTY_BOT_GROUP_MISSING_OPERATIONS,
  MAX_EARLIER_OPERATIONS_QUERY,
  resetBotGroupPagingTracker,
  type BotGroupEarlierOperation,
  type BotGroupMissingOperations,
  type BotGroupPagingTracker
}

export type BotGroupHistoryPagingOptions = {
  target: RuntimeClientTarget
  sessionId: string
  operationIds: readonly string[]
  visible: boolean
  epoch: string | null
  readCurrent: boolean
  hasOlder: boolean
  loadingOlder: boolean
  olderHistoryGeneration: number
  journal: BotGroupJournalLookup
  oldestSequence: number | null
  holdsQueuedMessage: (operationId: string) => boolean
  loadOlder: StructuredAgentSessionLoadOlder
  retainHistory: () => () => void
  trimHistory: () => void
}

export async function queryEarliestEarlierOperation(params: {
  target: RuntimeClientTarget
  sessionId: string
  operationIds: readonly string[]
  beforeSequence: number
  epoch: string | null
  isCurrent: () => boolean
}): Promise<BotGroupEarlierOperation | null> {
  return queryEarliestBotGroupEarlierOperation({
    sessionId: params.sessionId,
    operationIds: params.operationIds,
    beforeSequence: params.beforeSequence,
    epoch: params.epoch,
    isCurrent: params.isCurrent,
    query: (request) =>
      callStructuredAgentSession<EarlierOperationsResult>(
        params.target,
        'agentSession.earlierOperations',
        request
      )
  })
}
