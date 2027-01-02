import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import {
  ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND,
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'

import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { BoundedMap } from '#shared/collections/bounded-map'
import type {
  AgentSessionTurnRetryActivity,
  AgentSessionTurnRetryReason
} from '#shared/agent-session/agent-session-wire'
import { spellProviderTimelineKey } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'

import type { AcpDialect, AcpDialectNotification, AcpTurnEnding } from '../acp-dialects/acp-dialect'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { ACP_SUBSTANTIVE_UPDATES } from './acp-session-update'
import {
  AcpProvisionalFailureNotices,
  type PendingAcpFailureNotice
} from './acp-provisional-failure-notices'

import {
  acpStopReasonFailed,
  type AcpTurnFailureReport,
  type AcpTurnFailureEvidence,
  mergeAcpTurnFailureEvidence
} from '../turns/acp-turn-failure-evidence'

const LIMIT_STOP_TEXT = new Map([
  ['max_tokens', 'reached its token limit, so the reply may be cut off.'],
  ['max_turn_requests', 'reached its limit of steps for one turn, so the work may be unfinished.']
])

/** Deduplicate failure rows by turn, accepting later reasons when earlier reports lacked one. */
export class AcpTurnFailures {
  private readonly rows = new BoundedMap<string, AcpTurnFailureEvidence>({
    maxEntries: 128
  })
  readonly provisional: AcpProvisionalFailureNotices
  private connectionRetry?: {
    turnId: string
    reason: AgentSessionTurnRetryReason
    attempt: number
  }
  onUnknownReset?: (turn: string) => void
  onDispose?: () => void
  private retryRun?: { item: string; turn: string | undefined; attempt: number }
  private retryRuns = 0
  private lost?: Error

  constructor(
    private readonly sessionId: string,
    private readonly dialect: AcpDialect,
    private readonly agentName: string | undefined,
    private readonly activeTurn: () => string | undefined
  ) {
    this.provisional = new AcpProvisionalFailureNotices(dialect)
  }

  has(turn: string): boolean {
    return this.rows.has(turn)
  }

  usageLimited = (turn: string) => this.rows.peek(turn)?.usageLimited === true

  needsReset = (turn: string): boolean =>
    this.rows.peek(turn)?.usageLimited === true && !this.rows.peek(turn)?.usageLimit?.resetsAt

  /** The agent's notice, once, that it dropped the session although its prompt then ended. */
  takeSessionLoss(): Error | undefined {
    const pendingLost = this.provisional.takeSessionLoss(this.activeTurn())
    const lost = this.lost ?? pendingLost
    this.lost = undefined
    return lost
  }

  observeRetry(turnId: string, retry: AgentSessionTurnRetryActivity | undefined): void {
    this.connectionRetry =
      retry?.kind === 'connection_error' && retry.reason && retry.attempt
        ? { turnId, reason: retry.reason, attempt: retry.attempt }
        : undefined
  }

  resolveNotification(
    input: Parameters<AcpProvisionalFailureNotices['resolve']>[0],
    emit: (entry: PendingAcpFailureNotice) => ProviderTimelineEvent[]
  ): { handled: boolean; events: ProviderTimelineEvent[] } {
    // The warning itself clears live retry activity before the pending notice settles.
    const { turn, extension } = input
    const retry = this.connectionRetry
    if (
      retry &&
      turn &&
      extension?.disposition === 'map' &&
      extension.failure?.failureDetail &&
      retry.turnId === spellProviderTimelineKey(this.sessionId, { source: 'provider', value: turn })
    ) {
      const notice = extension.failure.failureDetail
      const detail = this.dialect.connectionFailureDetail?.(notice, retry.reason, retry.attempt)
      if (detail) {
        extension.failure = {
          ...extension.failure,
          failureDetail: detail,
          failureFrame: notice
        }
      }
    }
    const provisional = this.provisional.resolve(input, emit, (turn) => this.commitPending(turn))
    if (provisional.handled) {
      return provisional
    }
    const events = [...provisional.events, ...this.notification(input.turn, input.extension)]
    const handled =
      input.extension?.disposition === 'map' &&
      input.extension.failure !== undefined &&
      input.standard !== undefined
    return { handled, events }
  }

  commitPending(turn: string): ProviderTimelineEvent[] {
    return this.provisional.take(turn).flatMap(this.commit)
  }

  private commit = (entry: PendingAcpFailureNotice): ProviderTimelineEvent[] =>
    this.notification(entry.turn, entry.extension, { skipSessionLoss: entry.lossTaken })

  settlePending(
    turn: string,
    stopReason: string,
    emit: (entry: PendingAcpFailureNotice) => ProviderTimelineEvent[]
  ): ProviderTimelineEvent[] {
    if (stopReason === 'cancelled' && !this.provisional.hasTakenLoss(turn)) {
      return this.provisional.take(turn).flatMap(emit)
    }
    const failed = acpStopReasonFailed(stopReason)
    return this.provisional
      .take(turn)
      .flatMap((entry) =>
        entry.extension.commitOnlyOnFailure && !failed ? emit(entry) : this.commit(entry)
      )
  }

  notification(
    turn: string | undefined,
    extension: AcpDialectNotification | undefined,
    options?: { skipSessionLoss?: boolean }
  ): ProviderTimelineEvent[] {
    const notice =
      extension?.disposition === 'map'
        ? (extension.failure?.failureFrame ?? extension.failure?.failureDetail)
        : undefined
    if (!options?.skipSessionLoss && notice && this.dialect.sessionLostNotice?.(notice)) {
      this.lost = new Error(notice)
    }
    return turn &&
      extension?.disposition === 'map' &&
      (extension.failureDetail || extension.failure)
      ? this.row(turn, {
          ...extension.failure,
          stopReason: extension.failure?.stopReason ?? 'error',
          failureDetail: extension.failureDetail ?? extension.failure?.failureDetail
        })
      : []
  }

  /** Revise one retrying row per run of retry notices; any other turn content ends the run. */
  retry(
    update: SessionUpdate,
    turn: string | undefined,
    at: number,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] | undefined {
    const retry = this.dialect.providerRetry?.(update)
    if (!retry) {
      if (retry === null || ACP_SUBSTANTIVE_UPDATES.includes(update.sessionUpdate)) {
        this.retryRun = undefined
      }
      return undefined
    }
    if (!this.retryRun || this.retryRun.turn !== turn) {
      // History gives each turn a fresh translator, often at one time, so the turn keeps keys apart.
      this.retryRuns += 1
      this.retryRun = {
        item: `provider-retry:${JSON.stringify([turn ?? null, at, this.retryRuns])}`,
        turn,
        attempt: 0
      }
    }
    this.retryRun.attempt = retry.attempt ?? this.retryRun.attempt + 1
    const failure = agentSessionFailureFact('providerRetrying', {
      retry: { ...retry, attempt: this.retryRun.attempt }
    })
    return [
      {
        type: 'item.update',
        item: this.retryRun.item,
        body: {
          kind: 'status',
          tone: 'warning',
          ...agentSessionFailureWords(failure, { agentName: this.agentName, surface: 'row' })
        },
        join
      }
    ]
  }

  /** A failure reported mid-turn still fails a turn the agent closes with end_turn. */
  ending(turn: string, reported: AcpTurnEnding): AcpTurnEnding {
    return reported.stopReason === 'end_turn' && this.rows.has(turn)
      ? { ...reported, stopReason: 'error' }
      : reported
  }

  ended(turn: string, ending: AcpTurnEnding): ProviderTimelineEvent[] {
    const limit = LIMIT_STOP_TEXT.get(ending.stopReason)
    if (limit && !this.rows.has(turn)) {
      return [
        {
          type: 'item.update',
          item: `turn-failure:${turn}`,
          body: {
            kind: 'status',
            tone: 'warning',
            text: `${this.agentName ?? 'The agent'} ${limit}`
          },
          join: { thread: this.sessionId, turn }
        }
      ]
    }
    return acpStopReasonFailed(ending.stopReason) ? this.row(turn, ending) : []
  }

  row(turn: string, report: AcpTurnFailureReport & { readUsageLimitReset?: true }) {
    const evidence = mergeAcpTurnFailureEvidence(this.rows.peek(turn), report)
    const events = this.write(turn, evidence, { thread: this.sessionId, turn }, report.stopReason)
    if (report.readUsageLimitReset && this.needsReset(turn)) {
      this.onUnknownReset?.(turn)
    }
    return events
  }

  /** Render already merged evidence; a host command passes its thread-only join. */
  write(
    turn: string,
    evidence: AcpTurnFailureEvidence,
    join: ProviderTimelineJoin,
    stopReason = 'error'
  ): ProviderTimelineEvent[] {
    const written = this.rows.peek(turn)
    const { notSignedIn: authenticationRequired, usageLimited, usageLimit: limit } = evidence
    const diagnostic = providerDiagnostic(evidence.text, 'person')
    if (
      written &&
      written.text === (diagnostic?.text ?? '') &&
      written.frame === evidence.frame &&
      written.notSignedIn === authenticationRequired &&
      written.modelNotSelected === evidence.modelNotSelected &&
      written.usageLimited === usageLimited &&
      written.usageLimit?.resetsAt === limit?.resetsAt &&
      written.usageLimit?.window === limit?.window &&
      written.predictionPermissionDenied === evidence.predictionPermissionDenied
    ) {
      return []
    }
    this.rows.set(turn, evidence)
    const failure = authenticationRequired
      ? agentSessionFailureFact('notSignedIn', {
          detail: diagnostic,
          ...(this.dialect.signInAccount ? { account: this.dialect.signInAccount } : {})
        })
      : evidence.modelNotSelected
        ? agentSessionFailureFact('modelNotSelected')
        : usageLimited
          ? agentSessionFailureFact('usageLimitReached', {
              detail: diagnostic,
              usageLimit: limit
            })
          : null
    return [
      {
        type: 'item.update',
        item: `turn-failure:${turn}`,
        body: {
          kind: 'status',
          tone: usageLimited ? 'warning' : 'error',
          ...(failure
            ? agentSessionFailureWords(failure, { agentName: this.agentName, surface: 'row' })
            : {
                text:
                  diagnostic?.text ??
                  this.dialect.failedTurnText?.(stopReason) ??
                  `${this.agentName ?? 'The agent'} ended this turn with an error.`,
                // The agent's own line, under Details, behind the sentence drawn from it.
                ...((evidence.frame || evidence.predictionPermissionDenied) && {
                  providerFrame: {
                    provider: this.agentName ?? 'agent',
                    kind: evidence.predictionPermissionDenied
                      ? ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND
                      : 'failure-notice',
                    payload: boundPayload(
                      evidence.frame ?? diagnostic?.text ?? '',
                      PROVIDER_FRAME_PAYLOAD_LIMITS
                    )
                  }
                })
              })
        },
        join
      }
    ]
  }
}
