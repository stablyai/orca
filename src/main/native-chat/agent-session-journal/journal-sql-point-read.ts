import { claudeUpdateTarget } from './continuation/journal-sql-claude-update'
import { readCodexReplies } from './provider-history/journal-domain-codex-replies'
import { readJournalDomainCodexHistory } from './provider-history/journal-domain-codex-history'
import { readJournalDomainPiHistory } from './provider-history/journal-domain-pi-history'
import { readClaudeHistoryHead } from '../../claude/transcripts/claude-transcript-journal-rows'
import { planJournalDomainRewindCut } from './rewind/journal-domain-rewind-cut'
import { readJournalDomainMailObservation } from './submissions/journal-domain-mail-observation'
import { readJournalDomainOutline } from './outline/journal-domain-outline'
import {
  readJournalDomainForkBoundary,
  readJournalDomainSavedContent
} from './forks/journal-domain-fork-reads'
import { readJournalSqlRequestFailure } from './request-failures/journal-sql-request-failure-read'
import { readJournalDomainConsumer } from './chat-reads/journal-domain-consumer-reads'
import { readJournalDomainBotAsks } from './chat-reads/journal-domain-bot-asks'
import { readJournalDomainTurnAnswersConversation } from './chat-reads/journal-domain-turn-attribution'
import { readJournalDomainRewindTarget } from './rewind/journal-domain-rewind-target'
import { readJournalGeneration } from './item-lifecycle/journal-generation-read'
import { readJournalDomainAcceptedSendUnopened } from './submissions/journal-domain-accepted-unopened'
import { readJournalDomainSourceItems } from './items/journal-domain-source-items'
import { readJournalDomainPublication } from './chat-reads/journal-domain-publication-read'
import { readJournalDomainEntity } from './chat-reads/journal-domain-entity-read'
import { readJournalDomainLifecycle } from './item-lifecycle/journal-sql-lifecycle-reads'
import type Database from '../../sqlite/sync-database'
import { readJournalSqlObserver } from './status/journal-sql-observer-read'
import { readJournalSqlWork } from './current-work/journal-sql-work-read'
import { readJournalSqlProjection } from './sql-reader/journal-sql-read-transaction'
import type { JournalSqlScope } from './chat-reads/journal-sql-scope'
import { readJournalSqlInput } from './input-order/journal-sql-input-reads'
import { JournalSqlStatusContext } from './status/journal-sql-status-context'
import {
  readJournalSqlUsageLimitCut,
  readJournalSqlUsageLimitCutBounded,
  readJournalSqlOrcaStopCut
} from './journal-sql-status-cuts'
import { readTerminalUsageLimitStatus } from './status/journal-sql-usage-limit-lookup'
import { readJournalSqlSweepCut } from './continuation/journal-sql-signed-out-continue'
import { readJournalSqlStatusState } from './status/journal-sql-status-state'
import { readJournalSqlStatusIndicators } from './status/journal-sql-status-indicators'
import { readJournalSqlQueue } from './queued-messages/journal-sql-queue-read'
import { readJournalDomainItems } from './history/journal-sql-item-reads'
import { readJournalFindContext, readJournalFindRows } from './find/journal-domain-find'
import type { JournalFindTextsRead, JournalFindTextsResult } from './find/journal-find-reads'
import { readJournalSqlUnresponsiveCut } from './journal-sql-unresponsive-cut'
import {
  readJournalDomainAcpHistory,
  readJournalDomainAcpHistoryItems,
  readJournalDomainAcpHistoryRows
} from './provider-history/journal-domain-acp-history'
import { readJournalDomainAcpBackgroundTasks } from './provider-history/journal-domain-acp-background-tasks'

export type { JournalSqlPointRead, JournalSqlPointReadResult } from './journal-sql-point-read-types'
import type { JournalSqlPointRead, JournalSqlPointReadResult } from './journal-sql-point-read-types'

/** Loads markdown projection lazily so idle journal readers never parse remark/rehype. */
export async function readJournalSqlFindTexts(
  db: Database.Database,
  sessionId: string,
  operation: JournalFindTextsRead
): Promise<JournalFindTextsResult> {
  const { readJournalFindTexts } = await import('./find/journal-domain-find-texts')
  return readJournalSqlProjection(db, sessionId, (scope) => readJournalFindTexts(scope, operation))
}

/** Point procedures decode only the named entity and its captured incarnations. */
export function readJournalSqlPoint(
  db: Database.Database,
  request: JournalSqlPointRead
): JournalSqlPointReadResult {
  return readJournalSqlProjection(db, request.sessionId, (scope) => read(scope, request.operation))
}

function read(
  scope: JournalSqlScope,
  operation: JournalSqlPointRead['operation']
): JournalSqlPointReadResult {
  switch (operation.kind) {
    case 'find-rows':
      return readJournalFindRows(scope, operation)
    case 'find-context':
      return readJournalFindContext(scope, operation)
    case 'continuation-transcript':
      throw new Error('continuation-transcript must be dispatched via stageContinuationTranscript')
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
    case 'turn-continuation':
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
    case 'usage-limited-workflows':
      return readJournalDomainConsumer(scope, operation)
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
        observation: readJournalSqlObserver(
          new JournalSqlStatusContext(scope, 'status'),
          operation.input
        )
      }
    case 'status-indicators': {
      const state = new JournalSqlStatusContext(scope)
      return {
        kind: 'status-indicators',
        indicators: readJournalSqlStatusIndicators(state, operation.input)
      }
    }
    case 'status-state': {
      const state = new JournalSqlStatusContext(scope, 'status')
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
    case 'orca-stop-cut':
    case 'unresponsive-cut': {
      const state = new JournalSqlStatusContext(scope)
      if (operation.kind === 'unresponsive-cut') {
        return {
          kind: 'unresponsive-cut',
          cut: readJournalSqlUnresponsiveCut(state, 0, operation.target)
        }
      }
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
        ? {
            kind: 'usage-limit-cut',
            cut: readJournalSqlUsageLimitCut(state, 0, operation.switchingFrom)
          }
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
    case 'has-claude-history-items':
    case 'claude-history-prompts':
    case 'canonical-item-ids':
      return readJournalDomainItems(
        scope.db,
        { sessionId: scope.sessionId, epoch: scope.epoch },
        operation
      )
    case 'claude-update':
      return { kind: operation.kind, target: claudeUpdateTarget(scope) }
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
    case 'handoff-carrier':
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
