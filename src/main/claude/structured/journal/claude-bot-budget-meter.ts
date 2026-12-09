import { claudeListedCostCheckpoint } from './claude-bot-budget-checkpoint'
export { claudeListedCostCheckpoint } from './claude-bot-budget-checkpoint'
import { createHash } from 'node:crypto'
import {
  compareAppVersions,
  parseCliVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import type { ClaudeSession } from '../claude-structured-session-state'
import type {
  BotBudgetSourceEvidence,
  BotBudgetUsageObservation
} from '../../../../shared/bots/bot-daily-budget'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type {
  StructuredAgentSessionEventSink,
  StructuredAgentSessionSinkAdmission
} from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import type {
  ClaudeJournalTranslator,
  ClaudeJournalTranslatorDeps
} from './claude-journal-translator-contract'
import type { ClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-resolution'
import { createClaudeFinalOutputCoverage } from './claude-final-output-coverage'
import { claudeResultEndedStepEarly } from '../turns/claude-result-outcome'

const accepted: StructuredAgentSessionSinkAdmission = { accepted: true }

export async function claudeBudgetCoverage(
  session: ClaudeSession | undefined
): Promise<BotBudgetSourceEvidence | null> {
  await session?.startupSettings
  const version = parseCliVersion(session?.translator?.cliVersion)
  return session?.translator &&
    version &&
    compareAppVersions(version, '2.1.268') >= 0 &&
    session.initialization.budgetSourceSupported === true &&
    session.initialization.budgetSettingsVerified === true
    ? session.translator.budgetSource()
    : null
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function identifier(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null
}

export function claudeBudgetSourceStartsAtZero(
  launch: ClaudeStructuredLaunch | null,
  connection: ClaudeStreamJsonConnection | null,
  providerSessionId: string
): boolean {
  return Boolean(
    launch &&
    connection &&
    !('kept' in connection) &&
    !launch.configuredProgram &&
    !launch.resumesTranscript &&
    !launch.options.resume &&
    !launch.options.forkSession &&
    !launch.forkedFromKey &&
    launch.options.sessionId === providerSessionId &&
    launch.providerSessionId === providerSessionId
  )
}

export function claudeBudgetSourceCapture(
  current: () => readonly [ClaudeStructuredLaunch | null, ClaudeStreamJsonConnection | null]
): (providerSessionId: string) => boolean {
  return (providerSessionId) => claudeBudgetSourceStartsAtZero(...current(), providerSessionId)
}

export class ClaudeBotBudgetMeter {
  private readonly pending: BotBudgetUsageObservation[] = []
  private failed = false
  private ambiguousReset = false
  private lastSessionId: string | null = null
  private sourceTouched = false
  private acquisitionObserved = false
  private readonly coverage: ReturnType<typeof createClaudeFinalOutputCoverage>
  readonly sink: StructuredAgentSessionEventSink

  constructor(
    private readonly deps: Pick<
      ClaudeJournalTranslatorDeps,
      | 'sink'
      | 'meterBudgetUsage'
      | 'goalBackgroundWork'
      | 'onBackgroundTaskJournalFailure'
      | 'budgetSourceStartsAtZero'
      | 'steerAwaitingEcho'
    >
  ) {
    this.coverage = createClaudeFinalOutputCoverage(deps.sink)
    this.sink = this.coverage.sink
  }

  get admitted(): boolean {
    return this.coverage.admitted && !this.failed && this.pending.length === 0
  }

  get sourceEvidence(): BotBudgetSourceEvidence | null {
    const sessionId = this.lastSessionId
    const fresh = Boolean(
      sessionId && !this.sourceTouched && this.deps.budgetSourceStartsAtZero?.(sessionId)
    )
    return this.deps.meterBudgetUsage &&
      sessionId &&
      !this.ambiguousReset &&
      (fresh || this.acquisitionObserved)
      ? {
          provider: 'claude',
          sourceId: `claude:${sessionId}`,
          ...(fresh ? { startsAtZero: true as const } : {})
        }
      : null
  }

  bind(translator: Omit<ClaudeJournalTranslator, 'budgetSource'>): ClaudeJournalTranslator {
    return Object.assign(translator, { budgetSource: () => this.sourceEvidence })
  }

  observe(
    message: Record<string, unknown>,
    scope: AgentJournalTurnScope,
    observedAt: number
  ): void {
    if (
      !this.deps.meterBudgetUsage ||
      !this.sink.recordBudgetUsage ||
      !isRootClaudeFrame(message)
    ) {
      return
    }
    if (message.type === 'conversation_reset') {
      this.ambiguousReset = true
      this.acquisitionObserved = false
      return
    }
    const currentSessionId = identifier(message.session_id)
    if (currentSessionId && currentSessionId !== this.lastSessionId) {
      this.lastSessionId = currentSessionId
      this.ambiguousReset = false
      this.sourceTouched = false
      this.acquisitionObserved = false
    }
    const stream = record(message.event)
    const response =
      message.type === 'assistant'
        ? record(message.message)
        : stream?.type === 'message_start'
          ? record(stream.message)
          : null
    const responseId = identifier(response?.id)
    if (responseId && currentSessionId && scope.kind === 'turn') {
      this.acquisitionObserved = false
      this.enqueue({
        provider: 'claude',
        mode: 'incomplete',
        sourceId: `claude:${currentSessionId}`,
        eventId: `request:${responseId}`,
        turnItemId: scope.turnItemId,
        occurredAt: observedAt,
        model: null
      })
    }
    if (message.type !== 'result') {
      return
    }
    if (scope.kind !== 'turn') {
      this.sourceTouched = true
      this.acquisitionObserved = false
      return
    }
    const sessionId = identifier(message.session_id)
    if (!sessionId) {
      this.fail('Claude budget checkpoint omitted its session identity')
      return
    }
    if (this.lastSessionId !== null && this.lastSessionId !== sessionId) {
      this.ambiguousReset = false
    }
    this.lastSessionId = sessionId
    const uuid = identifier(message.uuid)
    const index = message.result_index
    const resultIndex =
      Number.isSafeInteger(index) && typeof index === 'number' && index >= 0 ? index : null
    const checkpoint = claudeListedCostCheckpoint(message)
    const complete =
      uuid !== null &&
      resultIndex !== null &&
      !this.ambiguousReset &&
      checkpoint.costMicrousd !== null &&
      !(claudeResultEndedStepEarly(message) && this.deps.steerAwaitingEcho?.()) &&
      this.deps.goalBackgroundWork?.() === 'exited'
    const identity =
      uuid ??
      createHash('sha256')
        .update(
          JSON.stringify([scope.turnItemId, index, message.total_cost_usd, message.modelUsage])
        )
        .digest('hex')
    this.enqueue({
      provider: 'claude',
      mode: 'checkpoint',
      sourceId: `claude:${sessionId}`,
      eventId: identity,
      turnItemId: scope.turnItemId,
      occurredAt: observedAt,
      model: checkpoint.model,
      costMicrousd:
        uuid && resultIndex !== null && !this.ambiguousReset ? checkpoint.costMicrousd : null,
      resultIndex,
      ...(resultIndex === 0 &&
      this.deps.budgetSourceStartsAtZero?.(sessionId) &&
      !this.ambiguousReset
        ? { sourceStartsAtZero: true as const }
        : {}),
      complete
    })
    this.sourceTouched = true
    this.acquisitionObserved = complete && this.admitted
  }

  private enqueue(observation: BotBudgetUsageObservation): void {
    if (this.pending.length >= 64) {
      this.fail('Claude budget checkpoint delivery capacity exceeded')
      return
    }
    this.pending.push(observation)
    this.retry()
  }

  retry(): StructuredAgentSessionSinkAdmission {
    if (this.failed) {
      return { accepted: false, reason: 'failed' }
    }
    while (this.pending.length > 0) {
      const observation = this.pending[0]!
      const admission = this.sink.recordBudgetUsage?.(observation) ?? accepted
      if (!admission.accepted) {
        if (admission.reason !== 'backpressure') {
          this.fail('Claude budget checkpoint could not be recorded')
        }
        return admission
      }
      this.acquisitionObserved = observation.mode === 'checkpoint' && observation.complete
      this.pending.shift()
    }
    return accepted
  }

  retryBefore(
    next: () => StructuredAgentSessionSinkAdmission
  ): StructuredAgentSessionSinkAdmission {
    const admission = this.retry()
    return admission.accepted ? next() : admission
  }

  private fail(message: string): void {
    if (this.failed) {
      return
    }
    this.failed = true
    const error = new Error(message)
    if (this.deps.onBackgroundTaskJournalFailure) {
      this.deps.onBackgroundTaskJournalFailure(error)
    } else {
      throw error
    }
  }
}
