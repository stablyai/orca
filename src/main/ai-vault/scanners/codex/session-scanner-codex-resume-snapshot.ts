import type { AiVaultSessionPreviewMessage } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { CodexUsageSnapshot, SessionAccumulator } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import type { CodexSessionParseState } from './session-scanner-codex-parser'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

// Bump when the Codex fold changes meaning, so older snapshots fall back to one full parse.
const CODEX_SNAPSHOT_VERSION = 2

type AccumulatorSnapshot = Omit<
  SessionAccumulator,
  | 'messages'
  | 'antigravityOpeningPrompt'
  | 'antigravitySubagent'
  | 'copilotCumulativeShutdownTokens'
>

const NULLABLE_STRING_FIELDS = [
  'title',
  'fallbackTitle',
  'cwd',
  'branch',
  'model',
  'createdAt',
  'updatedAt',
  'firstUserPrompt',
  'lastUserPrompt'
] as const
const OPTIONAL_STRING_FIELDS = ['codexTurnId', 'codexOpeningTurnId'] as const
const NUMBER_FIELDS = [
  'messageCount',
  'totalTokens',
  'queuedMessageCount',
  'subagentTranscriptCount',
  'earliestTimestampMs',
  'latestTimestampMs'
] as const
const USAGE_FIELDS = [
  'inputTokens',
  'cachedInputTokens',
  'outputTokens',
  'reasoningOutputTokens',
  'totalTokens'
] as const
const PREVIEW_ROLES: ReadonlySet<string> = new Set<AiVaultSessionPreviewMessage['role']>([
  'user',
  'assistant',
  'system',
  'tool',
  'unknown'
])

/** Plain data only: the message sink is runtime-only and is rebound on restore. */
export function codexParseStateSnapshot(state: CodexSessionParseState): unknown {
  // Non-user transcripts stop after their first record; resuming them saves nothing.
  if (state.nonUserOrigin !== null) {
    return undefined
  }
  const { messages: _messages, ...accumulator } = state.accumulator
  return {
    v: CODEX_SNAPSHOT_VERSION,
    accumulator: {
      ...accumulator,
      previewMessages: accumulator.previewMessages.map((message) => ({ ...message }))
    },
    previousTotals: state.previousTotals,
    sawSessionMeta: state.sawSessionMeta,
    inInitialContext: state.inInitialContext,
    historyMode: state.historyMode,
    titleSource: state.titleSource
  }
}

/** Snapshots come from disk: anything off-shape is a miss that costs one full parse. */
export function readCodexParseStateSnapshot(
  value: unknown,
  filePath: string,
  messages: TranscriptMessageSink
): CodexSessionParseState | null {
  if (!isPlainRecord(value) || value.v !== CODEX_SNAPSHOT_VERSION) {
    return null
  }
  const accumulator = readAccumulator(value.accumulator, filePath)
  const { previousTotals, sawSessionMeta, historyMode, titleSource, inInitialContext } = value
  if (
    !accumulator ||
    !isUsage(previousTotals) ||
    typeof sawSessionMeta !== 'boolean' ||
    (inInitialContext !== undefined && typeof inInitialContext !== 'boolean') ||
    !isNullableString(historyMode) ||
    (titleSource !== null && titleSource !== 'meta' && titleSource !== 'user')
  ) {
    return null
  }
  if (inInitialContext === undefined && sawSessionMeta && historyMode !== 'paginated') {
    // An old checkpoint can outlive its repaired row or end before the first turn.
    const marker = '<environment_context>'
    const hasRequest = titleSource === 'user' || accumulator.lastUserPrompt !== null
    if (
      !hasRequest ||
      accumulator.title?.startsWith(marker) ||
      accumulator.firstUserPrompt?.startsWith(marker) ||
      accumulator.previewMessages.some((m) => m.role === 'user' && m.text.startsWith(marker))
    ) {
      return null
    }
  }
  return {
    accumulator: { ...accumulator, messages },
    previousTotals,
    nonUserOrigin: null,
    sawSessionMeta,
    inInitialContext: inInitialContext ?? false,
    historyMode,
    titleSource
  }
}

function readAccumulator(value: unknown, filePath: string): AccumulatorSnapshot | null {
  if (
    !isPlainRecord(value) ||
    value.agent !== 'codex' ||
    value.filePath !== filePath ||
    typeof value.sessionId !== 'string' ||
    typeof value.modifiedAt !== 'string' ||
    typeof value.previewMessagesTruncated !== 'boolean' ||
    (value.backgroundRun !== undefined && typeof value.backgroundRun !== 'boolean') ||
    !OPTIONAL_STRING_FIELDS.every(
      (field) => value[field] === undefined || typeof value[field] === 'string'
    ) ||
    !NULLABLE_STRING_FIELDS.every((field) => isNullableString(value[field])) ||
    !NUMBER_FIELDS.every((field) => Number.isFinite(value[field])) ||
    !Array.isArray(value.previewMessages) ||
    !value.previewMessages.every(isPreviewMessage)
  ) {
    return null
  }
  const snapshot: AccumulatorSnapshot = {
    agent: 'codex',
    sessionId: value.sessionId,
    filePath,
    modifiedAt: value.modifiedAt,
    previewMessages: value.previewMessages.map((message) => ({ ...message })),
    previewMessagesTruncated: value.previewMessagesTruncated,
    title: null,
    fallbackTitle: null,
    cwd: null,
    branch: null,
    model: null,
    createdAt: null,
    updatedAt: null,
    firstUserPrompt: null,
    lastUserPrompt: null,
    messageCount: 0,
    totalTokens: 0,
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    earliestTimestampMs: 0,
    latestTimestampMs: 0
  }
  if (typeof value.backgroundRun === 'boolean') {
    snapshot.backgroundRun = value.backgroundRun
  }
  for (const field of OPTIONAL_STRING_FIELDS) {
    const text = value[field]
    if (typeof text === 'string') {
      snapshot[field] = text
    }
  }
  for (const field of NULLABLE_STRING_FIELDS) {
    snapshot[field] = readNullableString(value[field])
  }
  for (const field of NUMBER_FIELDS) {
    snapshot[field] = Number(value[field])
  }
  return snapshot
}

function isPreviewMessage(value: unknown): value is AiVaultSessionPreviewMessage {
  return (
    isPlainRecord(value) &&
    typeof value.role === 'string' &&
    PREVIEW_ROLES.has(value.role) &&
    typeof value.text === 'string' &&
    isNullableString(value.timestamp)
  )
}

function isUsage(value: unknown): value is CodexUsageSnapshot | null {
  return (
    value === null ||
    (isPlainRecord(value) && USAGE_FIELDS.every((field) => Number.isFinite(value[field])))
  )
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function readNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}
