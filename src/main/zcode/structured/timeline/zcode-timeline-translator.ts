import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import { AGENT_SESSION_MODEL_SWITCHED_PRESENTATION } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import type { ZcodeSubagentTracker } from './zcode-subagents'
import { ZcodeToolStreamTranslator } from './zcode-tool-stream-translation'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export type ZcodeTranslatedEventResult = {
  events: ProviderTimelineEvent[]
  settledSend?: { clientMessageId: string; providerMessageId: string | null }
  turnEnded?: boolean
  shouldRefreshSubagents?: boolean
  shouldWithdrawPromptRequestId?: string
}

export class ZcodeTimelineTranslator {
  private readonly tools = new ZcodeToolStreamTranslator()
  private openTurnKey: string | null = null
  private readonly inFlight: { clientMessageId: string; text: string; requestedAt: number }[] = []
  private readonly turnInputMessageIds = new Map<string, string>()
  private modelSwitchNotedInTurn = false
  private lastRoutedModel: string | null = null

  constructor(
    readonly providerSessionId: string,
    private readonly subagents: ZcodeSubagentTracker
  ) {}

  get currentTurnKey(): string | null {
    return this.openTurnKey
  }

  beginSend(clientMessageId: string, text: string, requestedAt: number): void {
    this.inFlight.push({ clientMessageId, text, requestedAt })
  }

  forgetSend(clientMessageId: string): void {
    const idx = this.inFlight.findIndex((entry) => entry.clientMessageId === clientMessageId)
    if (idx !== -1) {
      this.inFlight.splice(idx, 1)
    }
  }

  inputMessageIdOf(turnKey: string | null): string | null {
    return turnKey ? (this.turnInputMessageIds.get(turnKey) ?? null) : null
  }

  noteRoutedModel(modelId: string, at: number): ProviderTimelineEvent[] {
    const previous = this.lastRoutedModel
    this.lastRoutedModel = modelId
    if (!previous || previous === modelId || this.modelSwitchNotedInTurn) {
      return []
    }
    this.modelSwitchNotedInTurn = true
    return [
      {
        type: 'item.close',
        item: `model-switch:${this.openTurnKey ?? at}:${modelId}`,
        join: {
          thread: this.providerSessionId,
          ...(this.openTurnKey ? { turn: this.openTurnKey } : {})
        },
        body: {
          kind: 'status',
          presentation: AGENT_SESSION_MODEL_SWITCHED_PRESENTATION,
          text: `Switched model to ${modelId}`
        }
      }
    ]
  }

  sessionEvent(type: string, payload: unknown, at: number): ZcodeTranslatedEventResult {
    switch (type) {
      case 'turn.started':
        return this.onTurnStarted(payload, at)
      case 'model.streaming':
        return {
          events: this.tools.modelStreaming(payload, this.openTurnKey, this.providerSessionId)
        }
      case 'tool.updated': {
        const res = this.tools.toolUpdated(
          payload,
          this.openTurnKey,
          this.providerSessionId,
          this.subagents,
          at
        )
        return {
          events: res.events,
          shouldRefreshSubagents: res.subagentToolSettled
        }
      }
      case 'turn.completed':
        return this.onTurnCompleted(payload, at)
      case 'turn.failed':
        return this.onTurnFailed(payload, at)
      case 'turn.steerDrained':
        return this.onSteerDrained(payload, at)
      case 'permission.resolved': {
        const rec = asRecord(payload)
        const requestId = readString(rec?.requestId)
        return {
          events: [],
          ...(requestId ? { shouldWithdrawPromptRequestId: requestId } : {})
        }
      }
      case 'session.updated':
        return this.onSessionUpdated(payload, at)
      default:
        return { events: [] }
    }
  }

  contextUsageFromSnapshot(snapshot: unknown, at: number): ProviderTimelineEvent[] {
    const rec = asRecord(snapshot)
    const runtime = asRecord(rec?.runtime)
    const ctx = asRecord(runtime?.contextUsage)
    const size = readNumber(ctx?.size)
    const used = readNumber(ctx?.used)
    if (!size || size <= 0) {
      return []
    }
    const cache = asRecord(ctx?.cache)
    const cacheRead = readNumber(cache?.cacheReadTokens) ?? 0
    const cacheWrite = readNumber(cache?.cacheWriteTokens) ?? 0
    const rawInput = readNumber(cache?.inputTokens) ?? used ?? 0
    const usage: AgentSessionContextUsage = {
      window: { tokens: size, capturedAt: at },
      ...(used !== undefined && used > 0
        ? {
            used: {
              kind: 'estimate',
              usage: {
                inputTokens: Math.max(0, rawInput - cacheRead - cacheWrite),
                cacheCreationInputTokens: cacheWrite,
                cacheReadInputTokens: cacheRead,
                outputTokens: 0
              },
              capturedAt: at
            }
          }
        : {})
    }
    return [
      {
        type: 'context.usage',
        usage,
        join: {
          thread: this.providerSessionId,
          ...(this.openTurnKey ? { turn: this.openTurnKey } : {})
        }
      }
    ]
  }

  private onTurnStarted(payload: unknown, at: number): ZcodeTranslatedEventResult {
    const rec = asRecord(payload)
    const turnKey =
      readString(rec?.turnId) ??
      readString(rec?.foregroundExecutionId) ??
      readString(rec?.queryId) ??
      readString(rec?.messageId) ??
      `turn-${at}`
    const inputMsgId = readString(rec?.messageId) ?? readString(rec?.inputId) ?? null
    if (inputMsgId) {
      this.turnInputMessageIds.set(turnKey, inputMsgId)
    }

    this.openTurnKey = turnKey
    this.modelSwitchNotedInTurn = false
    this.subagents.noteTurnStarted(at)

    const events: ProviderTimelineEvent[] = [{ type: 'turn.open', turn: turnKey, at }]
    const matched = this.claimInFlightSend(readString(rec?.input))
    if (matched) {
      events.unshift({
        type: 'input.accepted',
        clientMessageId: matched.clientMessageId,
        requestedAt: matched.requestedAt,
        join: { thread: this.providerSessionId, turn: turnKey }
      })
    }
    return {
      events,
      ...(matched
        ? {
            settledSend: { clientMessageId: matched.clientMessageId, providerMessageId: inputMsgId }
          }
        : {})
    }
  }

  private onSteerDrained(payload: unknown, at: number): ZcodeTranslatedEventResult {
    const rec = asRecord(payload)
    const matched = this.claimInFlightSend(readString(rec?.input) ?? readString(rec?.content))
    if (!matched) {
      return { events: [] }
    }
    const inputMsgId = readString(rec?.messageId) ?? readString(rec?.inputId) ?? null
    return {
      events: [
        {
          type: 'input.accepted',
          clientMessageId: matched.clientMessageId,
          requestedAt: matched.requestedAt || at,
          join: {
            thread: this.providerSessionId,
            ...(this.openTurnKey ? { turn: this.openTurnKey } : {})
          }
        }
      ],
      settledSend: { clientMessageId: matched.clientMessageId, providerMessageId: inputMsgId }
    }
  }

  private onTurnCompleted(payload: unknown, at: number): ZcodeTranslatedEventResult {
    const rec = asRecord(payload)
    const turnKey = this.openTurnKey ?? readString(rec?.turnId)
    const durationMs = readNumber(rec?.durationMs) ?? readNumber(rec?.duration)
    const cancelled = readString(rec?.resultType) === 'cancelled'
    const events: ProviderTimelineEvent[] = []
    if (turnKey) {
      events.push({
        type: 'turn.end',
        turn: turnKey,
        at,
        state: cancelled ? 'interrupted' : 'completed',
        outcome: cancelled ? 'cancellation' : 'success',
        ...(durationMs !== undefined ? { durationMs } : {})
      })
    }
    this.openTurnKey = null
    this.tools.reset()
    return { events, turnEnded: true, shouldRefreshSubagents: true }
  }

  private onTurnFailed(payload: unknown, at: number): ZcodeTranslatedEventResult {
    const rec = asRecord(payload)
    const turnKey = this.openTurnKey ?? readString(rec?.turnId)
    const errorObj = asRecord(rec?.error)
    const message =
      readString(errorObj?.message) ??
      readString(rec?.message) ??
      readString(rec?.reason) ??
      'Turn failed'
    const cancelled = /abort|cancel|interrupt|stop/iu.test(message)
    const events: ProviderTimelineEvent[] = []

    if (!cancelled) {
      const fact = agentSessionFailureFact('providerResponseFailed', {
        detail: providerDiagnostic(message, 'person')
      })
      events.push({
        type: 'item.close',
        item: `turn-error:${turnKey ?? at}`,
        join: {
          thread: this.providerSessionId,
          ...(turnKey ? { turn: turnKey } : {})
        },
        body: {
          kind: 'status',
          ...agentSessionFailureWords(fact, { surface: 'row' })
        }
      })
    }

    if (turnKey) {
      events.push({
        type: 'turn.end',
        turn: turnKey,
        at,
        state: cancelled ? 'interrupted' : 'completed',
        outcome: cancelled ? 'cancellation' : 'failure'
      })
    }
    this.openTurnKey = null
    this.tools.reset()
    return { events, turnEnded: true, shouldRefreshSubagents: true }
  }

  private onSessionUpdated(payload: unknown, at: number): ZcodeTranslatedEventResult {
    const rec = asRecord(payload)
    if (!rec) {
      return { events: [] }
    }
    // SubagentSpawned / SubagentStopped map to session.updated in ZCode v3 protocol.
    if (
      readString(rec.childSessionId) ||
      (readString(rec.parentToolCallId) && readString(rec.agentId))
    ) {
      this.subagents.observeLifecycleEvent(rec, at)
      return { events: [], shouldRefreshSubagents: true }
    }
    // Context usage from model_complete events mapped to session.updated.
    const contextWindow = readNumber(rec.contextWindow)
    const usageRec = asRecord(rec.usage)
    if (contextWindow && contextWindow > 0 && usageRec) {
      const inputTokens = readNumber(usageRec.inputTokens) ?? readNumber(usageRec.input) ?? 0
      const outputTokens = readNumber(usageRec.outputTokens) ?? readNumber(usageRec.output) ?? 0
      const cacheRead =
        readNumber(usageRec.cacheReadTokens) ??
        readNumber(usageRec.cacheReadInputTokens) ??
        readNumber(usageRec.cacheRead) ??
        0
      const cacheWrite =
        readNumber(usageRec.cacheWriteTokens) ??
        readNumber(usageRec.cacheCreationInputTokens) ??
        readNumber(usageRec.cacheWrite) ??
        0
      if (inputTokens > 0 || cacheRead > 0 || cacheWrite > 0) {
        return {
          events: [
            {
              type: 'context.usage',
              usage: {
                window: { tokens: contextWindow, capturedAt: at },
                used: {
                  kind: 'estimate',
                  usage: {
                    inputTokens,
                    cacheCreationInputTokens: cacheWrite,
                    cacheReadInputTokens: cacheRead,
                    outputTokens
                  },
                  capturedAt: at
                }
              },
              join: {
                thread: this.providerSessionId,
                ...(this.openTurnKey ? { turn: this.openTurnKey } : {})
              }
            }
          ]
        }
      }
    }
    return { events: [] }
  }

  private claimInFlightSend(
    echoedText: string | undefined
  ): { clientMessageId: string; text: string; requestedAt: number } | undefined {
    if (this.inFlight.length === 0) {
      return undefined
    }
    if (echoedText !== undefined) {
      const exact = this.inFlight.findIndex((entry) => entry.text.trim() === echoedText.trim())
      if (exact !== -1) {
        return this.inFlight.splice(exact, 1)[0]
      }
    }
    return this.inFlight.shift()
  }
}
