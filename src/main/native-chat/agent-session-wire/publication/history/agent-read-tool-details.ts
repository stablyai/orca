import type {
  AgentReadOptions,
  AgentReadTool,
  AgentReadToolTiming
} from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatToolMetadata } from '../../../../../shared/native-chat/tools/native-chat-tool-identity'
import {
  boundToolInput,
  JOURNAL_RUNNING_PREVIEW_LIMITS
} from '../../../agent-session-journal/item-lifecycle/journal-payload-bounds'

function toolTiming(body: NativeChatToolMetadata): AgentReadToolTiming | undefined {
  if (body.durationMs !== undefined && Number.isFinite(body.durationMs) && body.durationMs >= 0) {
    return { source: 'provider', durationMs: body.durationMs }
  }
  const observed = body.observedTiming
  if (!observed || !Number.isFinite(observed.startedAt) || observed.startedAt < 0) {
    return undefined
  }
  const { startedAt, completedAt } = observed
  return {
    source: 'host-observed',
    startedAt,
    ...(completedAt === undefined || !Number.isFinite(completedAt) || completedAt < startedAt
      ? {}
      : { completedAt, durationMs: completedAt - startedAt })
  }
}

/** Running/imported calls may already carry the journal's bounded-input marker. */
function inputWasBounded(input: unknown): boolean {
  return (
    typeof input === 'object' &&
    input !== null &&
    'truncated' in input &&
    input.truncated === true &&
    'head' in input &&
    typeof input.head === 'string' &&
    'byteLength' in input &&
    typeof input.byteLength === 'number' &&
    'digest' in input &&
    typeof input.digest === 'string'
  )
}

/** Uses only the bounded history page; never hydrates full outputs or reads side files. */
export function agentReadToolDetails(
  item: AgentJournalRenderItem,
  options: AgentReadOptions
): Partial<AgentReadTool> & { shortened?: true } {
  if (item.body.kind !== 'tool-call') {
    return {}
  }
  const body = item.body
  const timing = options.timings ? toolTiming(body) : undefined
  const identity =
    (options.includeToolDetails || options.timings) && body.callId ? { callId: body.callId } : {}
  if (!options.includeToolDetails) {
    return { ...identity, ...(timing ? { timing } : {}) }
  }
  const input = boundToolInput(body.input ?? null, JOURNAL_RUNNING_PREVIEW_LIMITS)
  const inputTruncated =
    input !== (body.input ?? null) || inputWasBounded(input) || item.shortened === true
  const output = body.output
  const truncated = output?.truncated === true || item.shortened === true
  return {
    ...identity,
    details: {
      input,
      inputTruncated,
      ...(output
        ? { output: { text: output.head, truncated, byteLength: output.byteLength } }
        : {}),
      ...(body.exitCode === undefined ? {} : { exitCode: body.exitCode })
    },
    ...(timing ? { timing } : {}),
    ...(inputTruncated || truncated ? { shortened: true } : {})
  }
}
