import { readCodexReplies } from './journal-domain-codex-replies'
import { readJournalDomainCodexHistory } from './journal-domain-codex-history'
import { readJournalDomainPiHistory } from './journal-domain-pi-history'
import { readClaudeHistoryHead } from '../../claude/transcripts/claude-transcript-journal-rows'
import { planJournalDomainRewindCut } from './journal-domain-rewind-cut'
import { readJournalDomainMailObservation } from './journal-domain-mail-observation'
import { readJournalDomainOutline } from './journal-domain-outline'
import {
  readJournalDomainForkBoundary,
  readJournalDomainSavedContent
} from './journal-domain-fork-reads'
import { readJournalSqlRequestFailure } from './journal-sql-request-failure-read'
import { readJournalDomainConsumer } from './journal-domain-consumer-reads'
import { readJournalBotWakeUsage } from './journal-bot-wake-usage'
import { readJournalDomainBotAsks } from './journal-domain-bot-asks'
import { readJournalDomainTurnAnswersConversation } from './journal-domain-turn-attribution'
import { readJournalDomainRewindTarget } from './journal-domain-rewind-target'
import { readJournalGeneration } from './journal-generation-read'
import { readJournalDomainAcceptedSendUnopened } from './journal-domain-accepted-unopened'
import { readJournalDomainSourceItems } from './journal-domain-source-items'
import { readJournalDomainPublication } from './journal-domain-publication-read'
import { readJournalDomainEntity } from './journal-domain-entity-read'
import { readJournalDomainLifecycle } from './journal-sql-lifecycle-reads'
import type Database from '../../sqlite/sync-database'
import { readJournalSqlObserver } from './journal-sql-observer-read'
import { readJournalSqlWork } from './journal-sql-work-read'
import { readJournalSqlProjection } from './journal-sql-read-transaction'
import type { JournalSqlScope } from './journal-sql-scope'
import { readJournalSqlInput } from './journal-sql-input-reads'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import {
  readJournalSqlUsageLimitCut,
  readJournalSqlUsageLimitCutBounded,
  readJournalSqlOrcaStopCut
} from './journal-sql-status-cuts'
import { readTerminalUsageLimitStatus } from './journal-sql-usage-limit-lookup'
import { readJournalSqlSweepCut } from './journal-sql-signed-out-continue'
import { readJournalSqlStatusState } from './journal-sql-status-state'
import { readJournalSqlStatusIndicators } from './journal-sql-status-indicators'
import { readJournalSqlQueue } from './journal-sql-queue-read'
import { readJournalDomainItems } from './journal-sql-item-reads'
import { readJournalFindRows } from './journal-domain-find'
import type { JournalFindTextsRead, JournalFindTextsResult } from './journal-find-reads'
import {
  readJournalDomainAcpHistory,
  readJournalDomainAcpHistoryItems,
  readJournalDomainAcpHistoryRows
} from './journal-domain-acp-history'
import { readJournalDomainAcpBackgroundTasks } from './journal-domain-acp-background-tasks'

export type { JournalSqlPointRead, JournalSqlPointReadResult } from './journal-sql-point-read-types'
import type { JournalSqlPointRead, JournalSqlPointReadResult } from './journal-sql-point-read-types'

/** Loads markdown projection lazily so idle journal readers never parse remark/rehype. */
export async function readJournalSqlFindTexts(
  db: Database.Database,
  sessionId: string,
  operation: JournalFindTextsRead
): Promise<JournalFindTextsResult> {
  const { readJournalFindTexts } = await import('./journal-domain-find-texts')
  return readJournalSqlProjection(db, sessionId, (scope) => readJournalFindTexts(scope, operation))
}

/** Point procedures decode only the named entity and its captured incarnations. */
export function readJournalSqlPoint(
  db: Database.Database,
  request: JournalSqlPointRead
): JournalSqlPointReadResult {
  return readJournalSqlProjection(
    db,
    request.sessionId,
    (scope) => read(scope, request.operation),
    request.operation.kind === 'bot-wake-usage'
      ? () => ({ kind: 'bot-wake-usage', usage: null })
      : undefined
  )
}

function read(
  scope: JournalSqlScope,
  operation: JournalSqlPointRead['operation']
): JournalSqlPointReadResult {
  switch (operation.kind) {
    case 'find-rows':
      return readJournalFindRows(scope, operation)
    case 'find-texts':
      throw new Error('find-texts must be dispatched via readJournalSqlFindTexts')
    case 'mail-observation':
      return {
        kind: operation.kind,
        observation: readJournalDomainMailObservation(scope, operation.attempt)
      }
    case 'rewind-cut':
      return {
        kind: operation.kind,
        cut: planJournalDomainRewindCut(scope, operation.target)?.cut ?? null
      }
    case 'fork-boundary':
      return {
        kind: operation.kind,
        boundary: readJournalDomainForkBoundary(
          scope,
          operation.itemId,
          operation.inheritedAnchor,
          operation.compareSubmissions
        )
      }
    case 'saved-content':
      return { kind: operation.kind, content: readJournalDomainSavedContent(scope) }
    case 'conversation-outline':
      return {
        kind: operation.kind,
        ...readJournalDomainOutline(scope, operation.budgetBytes)
      }
    case 'request-failure':
    case 'running-request':
      return readJournalSqlRequestFailure(scope, operation)
    case 'rewind-target':
      return {
        kind: operation.kind,
        target: readJournalDomainRewindTarget(scope, operation.itemId)
      }
    case 'naming-prompt':
    case 'automation-run':
    case 'bot-memory-sources':
    case 'automation-result-notes':
    case 'operation-window':
    case 'turn-attribution':
    case 'prompt-item':
    case 'latest-task-list':
    case 'run-mentions':
    case 'turn-ran-since':
    case 'latest-person-accepted-at':
    case 'ended-turn-count':
    case 'send-fingerprints':
    case 'operation-sent':
    case 'accepted-send-of-row':
    case 'first-submitted-prompt':
      return readJournalDomainConsumer(scope, operation)
    case 'bot-wake-usage':
      return { kind: operation.kind, usage: readJournalBotWakeUsage(scope, operation.range) }
    case 'bot-asks':
      return { kind: operation.kind, asks: readJournalDomainBotAsks(scope, operation.limit) }
    case 'history-source-items':
      return {
        kind: operation.kind,
        items: readJournalDomainSourceItems(scope, operation.clientMessageIds)
      }
    case 'turn-answers-conversation':
      return {
        kind: operation.kind,
        answered: readJournalDomainTurnAnswersConversation(
          scope,
          operation.turnId,
          operation.conversation
        )
      }
    case 'fork-marker-group':
    case 'projected-stop-notes':
      return readJournalDomainPublication(scope, operation)
    case 'codex-replies':
      return { kind: operation.kind, order: readCodexReplies(scope, operation.input) }
    case 'codex-history':
      return { kind: operation.kind, history: readJournalDomainCodexHistory(scope, operation) }
    case 'pi-history':
      return {
        kind: operation.kind,
        history: readJournalDomainPiHistory(scope, new Set(operation.lineage))
      }
    case 'claude-history-head':
      return { kind: operation.kind, head: readClaudeHistoryHead(scope, operation.sessionId) }
    case 'acp-history':
      return { kind: 'acp-history', history: readJournalDomainAcpHistory(scope, operation) }
    case 'acp-history-rows':
      return {
        kind: 'acp-history-rows',
        rows: readJournalDomainAcpHistoryRows(scope, operation.itemIds)
      }
    case 'acp-history-items':
      return {
        kind: 'acp-history-items',
        ...readJournalDomainAcpHistoryItems(scope, operation.itemIds)
      }
    case 'acp-background-tasks':
      return {
        kind: 'acp-background-tasks',
        items: readJournalDomainAcpBackgroundTasks(scope, operation)
      }
    case 'generation':
      return { kind: 'generation', generation: readJournalGeneration(scope, operation.input) }
    case 'work':
      return {
        kind: 'work',
        answer: readJournalSqlWork(
          new JournalSqlStatusContext(
            scope,
            operation.input.operation.kind === 'state' || operation.input.operation.kind === 'input'
              ? operation.input.operation.kind
              : undefined
          ),
          operation.input
        )
      }
    case 'observer':
      return {
        kind: 'observer',
        observation: readJournalSqlObserver(new JournalSqlStatusContext(scope), operation.input)
      }
    case 'status-indicators': {
      const state = new JournalSqlStatusContext(scope)
      return {
        kind: 'status-indicators',
        indicators: readJournalSqlStatusIndicators(state, operation.input)
      }
    }
    case 'status-state': {
      const state = new JournalSqlStatusContext(scope)
      return {
        kind: 'status-state',
        status: readJournalSqlStatusState(state, operation.currentFence)
      }
    }
    case 'terminal-usage-limit-status':
      return {
        kind: operation.kind,
        status: readTerminalUsageLimitStatus(scope, operation.turnItemId)
      }
    case 'usage-limit-cut':
    case 'usage-limit-sweep-cut':
    case 'usage-limit-cut-bounded':
    case 'orca-stop-cut': {
      const state = new JournalSqlStatusContext(scope)
      if (operation.kind === 'usage-limit-cut-bounded') {
        return {
          kind: 'usage-limit-cut-bounded',
          ...readJournalSqlUsageLimitCutBounded(state, operation.maxRows)
        }
      }
      if (operation.kind === 'usage-limit-sweep-cut') {
        return { kind: 'usage-limit-sweep-cut', cut: readJournalSqlSweepCut(state) }
      }
      return operation.kind === 'usage-limit-cut'
        ? { kind: 'usage-limit-cut', cut: readJournalSqlUsageLimitCut(state) }
        : { kind: 'orca-stop-cut', cut: readJournalSqlOrcaStopCut(state) }
    }
    case 'input-read':
      return { kind: 'input-read', result: readJournalSqlInput(scope, operation.operation) }
    case 'items-by-kind':
    case 'context-floor':
    case 'running-turn':
    case 'options-context':
    case 'thread-goal-source':
    case 'claude-snapshot':
    case 'named-turn':
    case 'message-options':
    case 'continuation-context':
    case 'continuation-excerpts':
    case 'continuation-spill':
    case 'restart-cut':
    case 'history-items':
    case 'claude-history-prompts':
    case 'canonical-item-ids':
      return readJournalDomainItems(
        scope.db,
        { sessionId: scope.sessionId, epoch: scope.epoch },
        operation
      )
    case 'latest-prompt':
    case 'restart-progress':
    case 'outgrown-child':
    case 'execution-output-matches':
      return readJournalDomainLifecycle(
        scope.db,
        { sessionId: scope.sessionId, epoch: scope.epoch },
        operation
      )
    case 'metadata':
    case 'provider-turn-in-namespace':
    case 'saved-item-ids':
    case 'item':
    case 'item-detail':
    case 'item-launch-account':
    case 'submission':
    case 'submission-body':
    case 'acceptance':
    case 'item-provenance':
    case 'has-recorded-item':
    case 'presentation-removed':
    case 'canonical-item-id':
    case 'has-items':
    case 'provider-activity':
    case 'latest-stop':
    case 'turn-removed':
      return readJournalDomainEntity(scope, operation)
    case 'accepted-send-unopened':
      return {
        kind: 'accepted-send-unopened',
        unopened: readJournalDomainAcceptedSendUnopened(scope)
      }
    case 'queue':
      return { kind: 'queue', result: readJournalSqlQueue(scope, operation.operation) }
  }
}
