import { isPlainRecord } from '#shared/validation/plain-record'
import type {
  AiVaultAgent,
  AiVaultSessionPreviewMessage
} from '#shared/ai-vault/contracts/ai-vault-types'
import type { SessionAccumulator } from '../session-scanner-types'
import type { TranscriptMessageSink } from '../transcripts/session-transcript-consumers'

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
const NUMBER_FIELDS = [
  'messageCount',
  'totalTokens',
  'queuedMessageCount',
  'subagentTranscriptCount',
  'earliestTimestampMs',
  'latestTimestampMs'
] as const
const PREVIEW_ROLES: ReadonlySet<string> = new Set<AiVaultSessionPreviewMessage['role']>([
  'user',
  'assistant',
  'system',
  'tool',
  'unknown'
])

type SessionAccumulatorSnapshot = Omit<SessionAccumulator, 'messages'>

function clonePreviewMessage(message: AiVaultSessionPreviewMessage): AiVaultSessionPreviewMessage {
  return {
    role: message.role,
    text: message.text,
    timestamp: message.timestamp
  } satisfies Record<keyof AiVaultSessionPreviewMessage, unknown> & AiVaultSessionPreviewMessage
}

/** Plain data only: the message sink is runtime-only and is rebound on restore. */
export function sessionAccumulatorSnapshot(
  accumulator: SessionAccumulator
): SessionAccumulatorSnapshot {
  return {
    agent: accumulator.agent,
    sessionId: accumulator.sessionId,
    title: accumulator.title,
    fallbackTitle: accumulator.fallbackTitle,
    cwd: accumulator.cwd,
    branch: accumulator.branch,
    model: accumulator.model,
    filePath: accumulator.filePath,
    createdAt: accumulator.createdAt,
    updatedAt: accumulator.updatedAt,
    modifiedAt: accumulator.modifiedAt,
    messageCount: accumulator.messageCount,
    totalTokens: accumulator.totalTokens,
    previewMessages: accumulator.previewMessages.map(clonePreviewMessage),
    previewMessagesTruncated: accumulator.previewMessagesTruncated,
    antigravityOpeningPrompt: accumulator.antigravityOpeningPrompt,
    antigravitySubagent: accumulator.antigravitySubagent,
    copilotCumulativeShutdownTokens: accumulator.copilotCumulativeShutdownTokens,
    sessionOrigin: accumulator.sessionOrigin,
    firstUserPrompt: accumulator.firstUserPrompt,
    lastUserPrompt: accumulator.lastUserPrompt,
    queuedMessageCount: accumulator.queuedMessageCount,
    subagentTranscriptCount: accumulator.subagentTranscriptCount,
    earliestTimestampMs: accumulator.earliestTimestampMs,
    latestTimestampMs: accumulator.latestTimestampMs
  } satisfies Record<keyof SessionAccumulatorSnapshot, unknown> & SessionAccumulatorSnapshot
}

/** Snapshots come from disk: anything off-shape is a miss that costs one full parse. */
export function readSessionAccumulatorSnapshot(
  value: unknown,
  agent: AiVaultAgent,
  filePath: string,
  messages: TranscriptMessageSink
): SessionAccumulator | null {
  if (
    !isPlainRecord(value) ||
    value.agent !== agent ||
    value.filePath !== filePath ||
    typeof value.sessionId !== 'string' ||
    typeof value.modifiedAt !== 'string' ||
    typeof value.previewMessagesTruncated !== 'boolean' ||
    !NULLABLE_STRING_FIELDS.every((field) => isNullableString(value[field])) ||
    !NUMBER_FIELDS.every((field) => Number.isFinite(value[field])) ||
    !Array.isArray(value.previewMessages) ||
    !value.previewMessages.every(isPreviewMessage)
  ) {
    return null
  }
  // Keep exact createAccumulator field order to preserve a single monomorphic shape.
  return {
    agent,
    messages,
    sessionId: value.sessionId,
    title: readNullableString(value.title),
    fallbackTitle: readNullableString(value.fallbackTitle),
    cwd: readNullableString(value.cwd),
    branch: readNullableString(value.branch),
    model: readNullableString(value.model),
    filePath,
    createdAt: readNullableString(value.createdAt),
    updatedAt: readNullableString(value.updatedAt),
    modifiedAt: value.modifiedAt,
    messageCount: Number(value.messageCount),
    totalTokens: Number(value.totalTokens),
    previewMessages: value.previewMessages.map(clonePreviewMessage),
    previewMessagesTruncated: value.previewMessagesTruncated,
    antigravityOpeningPrompt: undefined,
    antigravitySubagent: undefined,
    copilotCumulativeShutdownTokens: undefined,
    sessionOrigin:
      value.sessionOrigin === 'main' ||
      value.sessionOrigin === 'orca' ||
      value.sessionOrigin === 'codex'
        ? value.sessionOrigin
        : undefined,
    firstUserPrompt: readNullableString(value.firstUserPrompt),
    lastUserPrompt: readNullableString(value.lastUserPrompt),
    queuedMessageCount: Number(value.queuedMessageCount),
    subagentTranscriptCount: Number(value.subagentTranscriptCount),
    earliestTimestampMs: Number(value.earliestTimestampMs),
    latestTimestampMs: Number(value.latestTimestampMs)
  } satisfies Record<keyof SessionAccumulator, unknown> & SessionAccumulator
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

export function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function readNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}
