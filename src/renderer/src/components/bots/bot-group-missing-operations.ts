import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  MAX_EARLIER_OPERATIONS_QUERY,
  type EarlierOperationsResult
} from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { StructuredAgentSessionLoadOlder } from '../native-chat/session/structured/read/structured-agent-session-read-owner-contract'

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
  journalItems: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  turnAnchors: ReadonlyMap<string, string>
  holdsQueuedMessage: (operationId: string) => boolean
  loadOlder: StructuredAgentSessionLoadOlder
  retainHistory: () => () => void
  trimHistory: () => void
}

export type BotGroupMissingOperations = {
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

export function resetBotGroupPagingTracker(
  paging: BotGroupPagingTracker,
  sessionKey: string,
  oldestSequence: number | null
): void {
  paging.sessionKey = sessionKey
  paging.lastOldestSequence = oldestSequence
  paging.earlierOperation = null
  paging.settledKey = null
  paging.failedAttempts = 0
  paging.inFlight = false
}

export function classifyMissingBotGroupOperations(
  operationIds: readonly string[],
  journalItems: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  turnAnchors: ReadonlyMap<string, string>,
  holdsQueuedMessage: (operationId: string) => boolean,
  oldestSequence: number | null
): BotGroupMissingOperations {
  if (operationIds.length === 0) {
    return EMPTY_BOT_GROUP_MISSING_OPERATIONS
  }
  const openedTurnByAnchor = new Map<string, string>()
  for (const [turnId, anchor] of turnAnchors) {
    openedTurnByAnchor.set(anchor, turnId)
  }
  const submissionById = new Map<string, AgentJournalSubmission>()
  for (const submission of submissions) {
    submissionById.set(submission.clientMessageId, submission)
    if (submission.queuedMessageId) {
      submissionById.set(submission.queuedMessageId, submission)
    }
  }
  const itemById = new Map<string, AgentJournalRenderItem>()
  const loadedTurnIds = new Set<string>()
  let clearFloor = 0
  for (const item of journalItems) {
    itemById.set(item.itemId, item)
    if (item.body.kind === 'status' && item.body.contextClear !== undefined) {
      clearFloor = Math.max(clearFloor, item.sequence)
    }
    if (readAgentJournalTurn(item.body) !== null) {
      loadedTurnIds.add(item.itemId)
      if (item.turnScope?.kind === 'turn') {
        loadedTurnIds.add(item.turnScope.turnItemId)
      }
    }
  }
  const candidates: string[] = []
  const seen = new Set<string>()
  let admittedOnPage = false
  for (let index = 0; index < operationIds.length; index += 1) {
    const id = operationIds[index]
    const submission = submissionById.get(id)
    const providerId = submission?.providerItemId
    const promptKey = agentJournalSubmissionKey(submission?.clientMessageId ?? id)
    const prompt = itemById.get(promptKey) ?? (providerId ? itemById.get(providerId) : undefined)
    const turnId =
      (prompt?.turnScope?.kind === 'turn' ? prompt.turnScope.turnItemId : undefined) ??
      openedTurnByAnchor.get(promptKey) ??
      (providerId ? openedTurnByAnchor.get(providerId) : undefined) ??
      submission?.answeredInTurn?.turnItemId
    if (turnId !== undefined && loadedTurnIds.has(turnId)) {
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
      const aboveClear = clearFloor === 0 || (openerSeq !== undefined && openerSeq > clearFloor)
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
    const result = await callStructuredAgentSession<EarlierOperationsResult>(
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
