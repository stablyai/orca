import { isBotGroupWokenOperation, type BotGroupJournalLookup } from '#shared/bots/groups/bot-group'
import { MAX_EARLIER_OPERATIONS_QUERY } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { StructuredAgentSessionLoadOlder } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-contract'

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
  retainHistory: () => (keepLoaded?: boolean) => void
  trimHistory: () => void
}

type BotGroupMissingOperations = {
  missingKey: string
  admittedOnPage: boolean
}

export const EMPTY_BOT_GROUP_MISSING_OPERATIONS: BotGroupMissingOperations = {
  missingKey: '',
  admittedOnPage: false
}

type BotGroupEarlierOperation = {
  sequence: number
  supportsFromSequence: boolean
}

export type BotGroupPagingTracker = {
  sessionKey: string
  lastOldestSequence: number | null
  earlierOperation: BotGroupEarlierOperation | null
  settledKey: string | null
  failedAttempts: number
  inFlight: boolean
  legacyHostKey: string | null
}

export function createBotGroupPagingTracker(): BotGroupPagingTracker {
  return {
    sessionKey: '',
    lastOldestSequence: null,
    earlierOperation: null,
    settledKey: null,
    failedAttempts: 0,
    inFlight: false,
    legacyHostKey: null
  }
}

/** Another session starts over; another oldest row makes what failed or settled worth a try again. */
export function followBotGroupPagingPosition(
  paging: BotGroupPagingTracker,
  sessionKey: string,
  oldestSequence: number | null,
  on: { onNewSession: () => void; onNewOldest: () => void }
): void {
  if (paging.sessionKey !== sessionKey) {
    on.onNewSession()
    paging.sessionKey = sessionKey
    paging.lastOldestSequence = oldestSequence
    paging.earlierOperation = null
    paging.settledKey = null
    paging.failedAttempts = 0
    paging.inFlight = false
  }
  if (paging.lastOldestSequence !== oldestSequence) {
    on.onNewOldest()
    paging.lastOldestSequence = oldestSequence
    paging.failedAttempts = 0
    paging.settledKey = null
  }
  if (
    paging.earlierOperation !== null &&
    oldestSequence !== null &&
    oldestSequence <= paging.earlierOperation.sequence
  ) {
    paging.earlierOperation = null
  }
}

export function classifyMissingBotGroupOperations(
  operationIds: readonly string[],
  journal: BotGroupJournalLookup,
  holdsQueuedMessage: (operationId: string) => boolean,
  oldestSequence: number | null
): BotGroupMissingOperations {
  if (operationIds.length === 0) {
    return EMPTY_BOT_GROUP_MISSING_OPERATIONS
  }
  const candidates: string[] = []
  const seen = new Set<string>()
  let admittedOnPage = false
  for (const id of operationIds) {
    // No chat has a send of this id to page to; its saved reply shows until its rows are read.
    if (isBotGroupWokenOperation(id)) {
      continue
    }
    const { submission, prompt, turnId } = journal.readOperation(id)
    if (turnId !== undefined && journal.hasTurnRecord(turnId)) {
      continue
    }
    if (seen.has(id) || holdsQueuedMessage(id)) {
      continue
    }
    if (submission && submission.dispatchState !== 'accepted') {
      continue
    }
    seen.add(id)
    candidates.push(id)
    if (submission?.dispatchState === 'accepted') {
      const openerSeq = prompt?.sequence
      const aboveClear =
        journal.clearFloor === 0 || (openerSeq !== undefined && openerSeq > journal.clearFloor)
      if (
        aboveClear &&
        (openerSeq === undefined || (oldestSequence !== null && openerSeq <= oldestSequence))
      ) {
        admittedOnPage = true
      }
    }
  }
  return {
    missingKey: candidates.join('\n'),
    admittedOnPage
  }
}

export async function queryEarliestEarlierOperation(params: {
  target: RuntimeClientTarget
  sessionId: string
  operationIds: readonly string[]
  beforeSequence: number
  epoch: string | null
  isCurrent: () => boolean
}): Promise<BotGroupEarlierOperation | null> {
  const { operationIds } = params
  let earliest: number | null = null
  let supportsFromSequence = true
  for (let offset = 0; offset < operationIds.length; offset += MAX_EARLIER_OPERATIONS_QUERY) {
    if (!params.isCurrent()) {
      return null
    }
    const result = await callStructuredAgentSession(
      params.target,
      'agentSession.earlierOperations',
      {
        sessionId: params.sessionId,
        operationIds: operationIds.slice(offset, offset + MAX_EARLIER_OPERATIONS_QUERY),
        beforeSequence: params.beforeSequence,
        ...(params.epoch ? { epoch: params.epoch } : {})
      }
    )
    if (!params.isCurrent()) {
      return null
    }
    supportsFromSequence &&= result?.supportsFromSequence === true
    const seq = result?.earliestSequence
    if (
      typeof seq === 'number' &&
      Number.isSafeInteger(seq) &&
      seq > 0 &&
      seq < params.beforeSequence
    ) {
      earliest = earliest === null ? seq : Math.min(earliest, seq)
    }
  }
  return earliest === null ? null : { sequence: earliest, supportsFromSequence }
}
