import {
  readClaudeModelFallback,
  claudeModelFallbackText
} from '../../../../shared/native-chat/transcript/notices/claude-model-fallback'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import type {
  AgentJournalPlainStatusItem,
  AgentJournalStatusItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { AgentSessionFailureRowWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  claudeUncheckedActionsFailureWords,
  isClaudeUncheckedActionsResult
} from '../../../../shared/native-chat/transcript/notices/claude-unchecked-actions-result'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { PROVIDER_FRAME_PAYLOAD_LIMITS } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { CLAUDE_STREAM_JSON_FRAME_KINDS } from '../../../native-chat/agent-session-wire/providers/claude-stream-json-frame-schema'
import {
  type UnhandledProviderFrameJournalItemOptions,
  readableProviderFrameText,
  unhandledProviderFrameJournalItem
} from '../../../native-chat/agent-session-wire/providers/unhandled-provider-frame'
import {
  claudeRecord,
  claudeText,
  type ClaudeMessageEnvelope
} from '../journal/claude-structured-item-translation'
import { claudeResultOutcome } from '../turns/claude-result-outcome'
import { claudeStreamTurnSource, isRootClaudeFrame } from '../turns/claude-turn-opening'
import { isUnmodeledClaudeSystemFrame } from '../../../native-chat/agent-session-wire/providers/provider-frame-disposition'
import {
  isClaudeToolUseContent,
  isClaudeToolResultContent
} from '../../../../shared/agent-hook-listener/providers/claude/transcripts/claude-tool-content'
import type { ClaudeRowStamp } from '../../subagents/claude-provisional-row-corrections'
import { writeClaudeStopReadings, type ClaudeStopCheck } from '../../claude-stop-readings'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import {
  CLAUDE_API_RETRY_FRAME_KIND,
  claudeApiRetryRowBody,
  createClaudeApiRetryRuns
} from '../journal/claude-api-retry-row'
import {
  CLAUDE_INFORMATIONAL_FRAME_KIND,
  claudeInformationalRowBody
} from '../journal/claude-informational-row'
import {
  redactProviderSecrets,
  redactProviderSecretsDeep
} from '../../../../shared/bots/bot-provider-errors'

export function claudeProviderFrameKind(message: Record<string, unknown>): string {
  const type = claudeText(message.type) ?? 'unknown'
  const subtype = claudeText(message.subtype)
  const eventType = claudeText(claudeRecord(message.event)?.type)
  return ['message', type, subtype ?? eventType].filter(Boolean).join(':')
}

// Skip unjournaled telemetry: thinking tallies, unhandled stream deltas and pings.
const PROGRESS_FRAME_KINDS: ReadonlySet<string> = new Set([
  'message:system:thinking_tokens',
  'message:stream_event:content_block_delta',
  'message:stream_event:ping'
])

/** No row to write, so buffered output need not flush ahead of this frame. */
export function isClaudeProgressFrame(message: Record<string, unknown>): boolean {
  const kind = claudeProviderFrameKind(message)
  return PROGRESS_FRAME_KINDS.has(kind) || isUnmodeledClaudeSystemFrame(kind)
}

const SETTLED_RESULT_KINDS: ReadonlySet<string> = new Set(
  CLAUDE_STREAM_JSON_FRAME_KINDS.filter((kind) => kind.startsWith('message:result:'))
)

/** Known results settle the turn directly; unknown subtypes need a fallback row. */
export function isSettledClaudeResultKind(kind: string): boolean {
  return SETTLED_RESULT_KINDS.has(kind)
}

/** How a failed result's row reads: text in place of the frame's, a typed failure with its
 *  sentence, or null to keep the frame's own text. */
export type ClaudeResultFailureDisplay =
  | string
  | null
  | (AgentSessionFailureRowWords & { tone: 'error' })

/** API errors may use the success subtype; classify the outcome before suppressing a failure row. */
export function claudeResultFailure(
  message: Record<string, unknown>,
  leftToStop = false
): { display: ClaudeResultFailureDisplay } | null {
  if (claudeResultOutcome(message, leftToStop) !== 'failure') {
    return null
  }
  if (isClaudeUncheckedActionsResult(message)) {
    return { display: { ...claudeUncheckedActionsFailureWords(), tone: 'error' } }
  }
  const errors = Array.isArray(message.errors)
    ? message.errors.flatMap((entry) => {
        const text = claudeText(entry)?.trim()
        return text ? [text] : []
      })
    : []
  if (errors.length > 0) {
    return { display: errors.join('\n') }
  }
  // Report failures even when the frame provides no readable explanation.
  return { display: claudeText(message.result)?.trim() || null }
}

/** Keep unknown wire kinds in disclosure, with readable placeholder text on the row. */
export const CLAUDE_UNRENDERABLE_CONTENT_TEXT = 'Claude sent content Orca cannot display yet'

export function isModeledClaudeContent(value: unknown): boolean {
  const part = claudeRecord(value)
  if (!part) {
    return false
  }
  if (part.type === 'text') {
    return claudeText(part.text) !== null
  }
  if (part.type === 'image') {
    const source = claudeRecord(part.source)
    if (source?.type === 'url') {
      return claudeText(source.url) !== null
    }
    // Local attachments replay with the base64 or file source Orca sent.
    return source?.type === 'base64' || source?.type === 'file'
  }
  if (isClaudeToolUseContent(part)) {
    return claudeText(part.id) !== null && claudeText(part.name) !== null
  }
  if (isClaudeToolResultContent(part)) {
    return claudeText(part.tool_use_id) !== null
  }
  // Redacted thinking arrives as an empty string plus a signature.
  return part.type === 'thinking' || part.type === 'redacted_thinking'
}

export function createClaudeProviderFrameFallback(
  sink: StructuredAgentSessionEventSink,
  acquisitionId: string,
  /** The frame's turn — the open one once `beforeAppend` ran — or the conversation. */
  turnScope: () => AgentJournalTurnScope,
  /** Active provider secrets to redact from every raw fallback payload before journaling. */
  secrets?: () => readonly string[]
): {
  /** Override visible wording; a status body also supplies tone and failure facts. */
  append: (
    kind: string,
    payload: unknown,
    display?:
      | string
      | null
      | Omit<AgentJournalPlainStatusItem, 'kind'>
      | (AgentSessionFailureRowWords & { tone: string }),
    /** Open a turn only if a row will be written. */
    beforeAppend?: () => void,
    options?: UnhandledProviderFrameJournalItemOptions & { liveRetryShown?: boolean },
    /** Attribute child output; omit for the session's own agent. */
    stamp?: ClaudeRowStamp,
    /** A Stop at the write position records `stopped` instead; null writes nothing. */
    stopReading?: {
      check: ClaudeStopCheck
      ran?: null
      stopped: { options?: UnhandledProviderFrameJournalItemOptions } | null
    }
  ) => boolean
} {
  let sequence = 0
  const retryRun = createClaudeApiRetryRuns()
  return {
    append: (kind, rawPayload, rawDisplay, beforeAppend, options, stamp, stopReading) => {
      sequence += 1
      const activeSecrets = secrets?.() ?? []
      const journalKind = redactProviderSecrets(kind, activeSecrets)
      const payload = redactProviderSecretsDeep(rawPayload, activeSecrets)
      const display =
        rawDisplay !== undefined && rawDisplay !== null
          ? redactProviderSecretsDeep(rawDisplay, activeSecrets)
          : rawDisplay
      const retrying = kind === CLAUDE_API_RETRY_FRAME_KIND ? claudeRecord(payload) : null
      if (retrying) {
        beforeAppend?.()
        // Revise one row per retry run.
        const identity = {
          provider: 'orca',
          clientMessageId: `provider-retry:claude:${acquisitionId}:${retryRun(retrying)}`
        } as const
        const baseBody = claudeApiRetryRowBody(retrying)
        const rowOptions = stamp?.(identity, baseBody) ?? { turnScope: turnScope() }
        const canShowLiveRetry =
          rowOptions.agentId === undefined &&
          isRootClaudeFrame(retrying) &&
          (rowOptions.turnScope.kind === 'turn' ||
            (options?.liveRetryShown === true && claudeStreamTurnSource(retrying) !== null))
        const body = canShowLiveRetry ? { ...baseBody, liveRetryShown: true as const } : baseBody
        sink.appendItem(identity, body, rowOptions)
        sink.publish()
        return true
      }
      if (kind === CLAUDE_INFORMATIONAL_FRAME_KIND) {
        const body = claudeInformationalRowBody(claudeRecord(payload) ?? {})
        if (!body) {
          return false
        }
        beforeAppend?.()
        const identity = {
          provider: 'orca',
          clientMessageId: `provider-frame:claude:${acquisitionId}:${sequence}`
        } as const
        sink.appendItem(identity, body, stamp?.(identity, body) ?? { turnScope: turnScope() })
        sink.publish()
        return true
      }
      const translated = unhandledProviderFrameJournalItem(
        'claude',
        journalKind,
        payload,
        PROVIDER_FRAME_PAYLOAD_LIMITS,
        options
      )
      if (!translated) {
        return false
      }
      beforeAppend?.()
      const identity = {
        provider: 'orca',
        clientMessageId: `provider-frame:claude:${acquisitionId}:${sequence}`
      } as const
      const shown = (translatedBody: typeof translated.body): AgentJournalStatusItem =>
        display && typeof display === 'object'
          ? { ...translatedBody, ...display }
          : typeof display === 'string' && display
            ? { ...translatedBody, text: display }
            : translatedBody
      const body = shown(translated.body)
      const rowOptions = stamp?.(identity, body) ?? { turnScope: turnScope() }
      if (stopReading) {
        const plain =
          stopReading.stopped &&
          unhandledProviderFrameJournalItem(
            'claude',
            journalKind,
            payload,
            PROVIDER_FRAME_PAYLOAD_LIMITS,
            stopReading.stopped.options
          )
        const stopped = plain ? { identity, body: plain.body } : null
        const readings = {
          ran: stopReading.ran === null ? null : { kind: 'literal' as const, identity, body },
          stopped: stopped && { kind: 'literal' as const, ...stopped },
          reservedBytes: estimateStructuredAgentSessionItemBytes(identity, body) * 2
        }
        if (
          writeClaudeStopReadings(sink, stopReading.check, readings, rowOptions, { publish: true })
        ) {
          return true
        }
      }
      sink.appendItem(identity, body, rowOptions)
      sink.publish()
      return true
    }
  }
}

export type ClaudeProviderFrameFallback = ReturnType<typeof createClaudeProviderFrameFallback>

/** Journal unknown content and empty assistant frames; empty user replays have nothing to display. */
export function appendUnmodeledContent(
  fallback: ClaudeProviderFrameFallback,
  envelope: ClaudeMessageEnvelope,
  message: Record<string, unknown>,
  beforeAppend: () => void,
  stamp: ClaudeRowStamp
): boolean {
  let changed = false
  for (const part of envelope.content.filter((part) => !isModeledClaudeContent(part))) {
    const partType = claudeText(claudeRecord(part)?.type) ?? 'unknown'
    const modelFallback = envelope.role === 'assistant' ? readClaudeModelFallback(part) : null
    changed =
      fallback.append(
        `message:${envelope.role}:content:${partType}`,
        part,
        modelFallback
          ? {
              text: claudeModelFallbackText(modelFallback),
              tone: 'notice',
              presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
            }
          : (readableProviderFrameText(part) ?? CLAUDE_UNRENDERABLE_CONTENT_TEXT),
        beforeAppend,
        undefined,
        stamp
      ) || changed
  }
  if (envelope.content.length === 0 && envelope.role === 'assistant') {
    // Empty placeholders do not prove work began and may have no later result to close a turn.
    changed =
      fallback.append(
        `message:${envelope.role}:empty`,
        message,
        undefined,
        undefined,
        undefined,
        stamp
      ) || changed
  }
  return changed
}
