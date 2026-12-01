import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentTurnAnchors } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import { MAX_EARLIER_OPERATIONS_QUERY } from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { NativeChatOlderPageResult } from '../native-chat/viewport/history/native-chat-pagination'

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
  holdsQueuedMessage: (operationId: string) => boolean
  loadOlder: () => Promise<NativeChatOlderPageResult>
  retainHistory: () => () => void
  trimHistory: () => void
}

export type BotGroupMissingOperations = {
  missingKey: string
  admittedOnPage: boolean
  missingPrecedesLoaded: boolean
  hasTurnRows: boolean
}

export const EMPTY_BOT_GROUP_MISSING_OPERATIONS: BotGroupMissingOperations = {
  missingKey: '',
  admittedOnPage: false,
  missingPrecedesLoaded: false,
  hasTurnRows: false
}

export type BotGroupPagingTracker = {
  sessionKey: string
  lastOldestSequence: number | null
  targetSequence: number | null
  settledKey: string | null
  failedAttempts: number
  inFlight: boolean
  legacyHostKey: string | null
  legacyPages: number
}

export function createBotGroupPagingTracker(): BotGroupPagingTracker {
  return {
    sessionKey: '',
    lastOldestSequence: null,
    targetSequence: null,
    settledKey: null,
    failedAttempts: 0,
    inFlight: false,
    legacyHostKey: null,
    legacyPages: 0
  }
}

export function resetBotGroupPagingTracker(
  paging: BotGroupPagingTracker,
  sessionKey: string,
  oldestSequence: number | null
): void {
  paging.sessionKey = sessionKey
  paging.lastOldestSequence = oldestSequence
  paging.targetSequence = null
  paging.settledKey = null
  paging.failedAttempts = 0
  paging.inFlight = false
  paging.legacyPages = 0
}

export function classifyMissingBotGroupOperations(
  operationIds: readonly string[],
  journalItems: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  holdsQueuedMessage: (operationId: string) => boolean,
  oldestSequence: number | null
): BotGroupMissingOperations {
  if (operationIds.length === 0) {
    return EMPTY_BOT_GROUP_MISSING_OPERATIONS
  }
  const openedTurnByAnchor = new Map<string, string>()
  for (const [turnId, anchor] of structuredAgentTurnAnchors(journalItems, submissions)) {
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
  for (const item of journalItems) {
    itemById.set(item.itemId, item)
    if (readAgentJournalTurn(item.body) !== null) {
      loadedTurnIds.add(item.itemId)
      if (item.turnScope?.kind === 'turn') {
        loadedTurnIds.add(item.turnScope.turnItemId)
      }
    }
  }
  const hasTurnRows = loadedTurnIds.size > 0
  let lastLoadedIndex = -1
  const candidates: { id: string; index: number }[] = []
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
      lastLoadedIndex = index
      continue
    }
    if (seen.has(id) || holdsQueuedMessage(id)) {
      continue
    }
    if (submission && submission.dispatchState !== 'accepted') {
      continue
    }
    seen.add(id)
    candidates.push({ id, index })
    if (submission?.dispatchState === 'accepted') {
      const openerSeq = prompt?.sequence
      if (openerSeq === undefined || (oldestSequence !== null && openerSeq <= oldestSequence)) {
        admittedOnPage = true
      }
    }
  }
  return {
    missingKey: candidates.map((entry) => entry.id).join('\n'),
    admittedOnPage,
    missingPrecedesLoaded: candidates.some((entry) => entry.index < lastLoadedIndex),
    hasTurnRows
  }
}

export async function queryEarliestEarlierOperation(params: {
  target: RuntimeClientTarget
  sessionId: string
  operationIds: readonly string[]
  beforeSequence: number
  epoch: string | null
  isCurrent: () => boolean
}): Promise<number | null> {
  const { operationIds } = params
  let earliest: number | null = null
  for (let offset = 0; offset < operationIds.length; offset += MAX_EARLIER_OPERATIONS_QUERY) {
    if (!params.isCurrent()) {
      return null
    }
    const result = await callStructuredAgentSession<{ earliestSequence: number | null }>(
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
    const seq = result?.earliestSequence
    if (typeof seq === 'number' && seq < params.beforeSequence) {
      earliest = earliest === null ? seq : Math.min(earliest, seq)
    }
  }
  return earliest
}
