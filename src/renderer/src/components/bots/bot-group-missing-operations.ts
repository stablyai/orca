import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { MAX_EARLIER_OPERATIONS_QUERY } from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { indexBotGroupJournal } from '../../../../shared/bots/bot-group'

function isBotGroupTurnLoaded(
  items: readonly AgentJournalRenderItem[],
  hasTurnRows: boolean
): boolean {
  if (items.length === 0) {
    return false
  }
  return !hasTurnRows || items.some((item) => item.body.kind === 'turn')
}

export type BotGroupMissingOperations = {
  missingKey: string
  admittedOnPage: boolean
  missingPrecedesLoaded: boolean
  hasTurnRows: boolean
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
  groupTurnItems: ReturnType<typeof indexBotGroupJournal>,
  holdsQueuedMessage: (operationId: string) => boolean,
  oldestSequence: number | null
): BotGroupMissingOperations {
  if (operationIds.length === 0) {
    return {
      missingKey: '',
      admittedOnPage: false,
      missingPrecedesLoaded: false,
      hasTurnRows: false
    }
  }
  const submissionById = new Map<string, AgentJournalSubmission>()
  for (const submission of submissions) {
    submissionById.set(submission.clientMessageId, submission)
    if (submission.queuedMessageId) {
      submissionById.set(submission.queuedMessageId, submission)
    }
  }
  const itemSequenceById = new Map<string, number>()
  let hasTurnRows = false
  for (const item of journalItems) {
    itemSequenceById.set(item.itemId, item.sequence)
    if (item.body.kind === 'turn') {
      hasTurnRows = true
    }
  }
  let lastLoadedIndex = -1
  const candidates: { id: string; index: number }[] = []
  const seen = new Set<string>()
  let admittedOnPage = false
  for (let index = 0; index < operationIds.length; index += 1) {
    const id = operationIds[index]
    if (isBotGroupTurnLoaded(groupTurnItems(id), hasTurnRows)) {
      lastLoadedIndex = index
      continue
    }
    if (seen.has(id) || holdsQueuedMessage(id)) {
      continue
    }
    const submission = submissionById.get(id)
    if (submission && submission.dispatchState !== 'accepted') {
      continue
    }
    seen.add(id)
    candidates.push({ id, index })
    if (submission?.dispatchState === 'accepted') {
      const openerSeq =
        itemSequenceById.get(agentJournalSubmissionKey(submission.clientMessageId)) ??
        (submission.providerItemId ? itemSequenceById.get(submission.providerItemId) : undefined)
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
