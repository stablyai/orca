import { basename, extname } from 'node:path'
import { generatedSessionTitle } from '#shared/ai-vault/contracts/ai-vault-session-title'
import type {
  AiVaultAgent,
  AiVaultSession,
  AiVaultSessionTitleKind
} from '#shared/ai-vault/contracts/ai-vault-types'
import { buildAiVaultResumeCommand } from '#shared/ai-vault/resume/ai-vault-resume-command'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type {
  FileWithMtime,
  ResumableSessionParseState,
  SessionAccumulator
} from '../session-scanner-types'
import { extractString } from '#shared/text/trimmed-string'
import { timestampMs } from './session-record-time'
import {
  NO_TRANSCRIPT_MESSAGES,
  type TranscriptMessageSink,
  type TranscriptSessionIdentity
} from '../transcripts/session-transcript-consumers'

export function createAccumulator(args: {
  agent: AiVaultAgent
  file: FileWithMtime
  sessionId: string
  messages?: TranscriptMessageSink
}): SessionAccumulator {
  return {
    agent: args.agent,
    messages: args.messages ?? NO_TRANSCRIPT_MESSAGES,
    sessionId: args.sessionId,
    title: null,
    fallbackTitle: null,
    cwd: null,
    branch: null,
    model: null,
    filePath: args.file.path,
    createdAt: null,
    updatedAt: null,
    modifiedAt: args.file.modifiedAt,
    messageCount: 0,
    totalTokens: 0,
    previewMessages: [],
    previewMessagesTruncated: false,
    antigravityOpeningPrompt: undefined,
    antigravitySubagent: undefined,
    copilotCumulativeShutdownTokens: undefined,
    sessionOrigin: undefined,
    firstUserPrompt: null,
    lastUserPrompt: null,
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    earliestTimestampMs: 0,
    latestTimestampMs: 0
  }
}

export function accumulatorSessionIdentity(
  accumulator: SessionAccumulator
): TranscriptSessionIdentity | null {
  const sessionId = accumulator.sessionId.trim()
  if (!sessionId || accumulator.antigravitySubagent) {
    return null
  }
  return {
    sessionId,
    cwd: accumulator.cwd,
    // Defer generated fallback titles until finalization so missing mid-read titles stay absent.
    title: accumulator.title ?? accumulator.fallbackTitle,
    createdAt: accumulator.createdAt,
    updatedAt: accumulator.updatedAt
  }
}

export function cloneSessionAccumulator(accumulator: SessionAccumulator): SessionAccumulator {
  return {
    agent: accumulator.agent,
    messages: accumulator.messages,
    sessionId: accumulator.sessionId,
    title: accumulator.title,
    fallbackTitle: accumulator.fallbackTitle,
    cwd: accumulator.cwd,
    latestCwd: accumulator.latestCwd,
    branch: accumulator.branch,
    model: accumulator.model,
    filePath: accumulator.filePath,
    createdAt: accumulator.createdAt,
    updatedAt: accumulator.updatedAt,
    modifiedAt: accumulator.modifiedAt,
    messageCount: accumulator.messageCount,
    totalTokens: accumulator.totalTokens,
    previewMessages: accumulator.previewMessages.slice(),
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
  }
}

// Use only when the accumulator contains all parser state; closure state needs a custom resume implementation.
export function accumulatorFoldResumeState(
  accumulator: SessionAccumulator,
  consumeRecordLine: (accumulator: SessionAccumulator, line: string) => void,
  titleKind?: AiVaultSessionTitleKind
): ResumableSessionParseState {
  return {
    consumeLine: (line) => consumeRecordLine(accumulator, line),
    identity: () => accumulatorSessionIdentity(accumulator),
    clone: () =>
      accumulatorFoldResumeState(
        cloneSessionAccumulator(accumulator),
        consumeRecordLine,
        titleKind
      ),
    touchFile: (file) => {
      accumulator.modifiedAt = file.modifiedAt
    },
    // Snapshot so appends cannot change published previews and sidecar merges stay outside the live fold.
    finalize: (platform, options) =>
      finalizeSession(cloneSessionAccumulator(accumulator), platform, {
        executionHostId: options?.executionHostId,
        executionHostPlatform: options?.executionHostPlatform,
        titleKind
      })
  }
}

/** The row id of one vault session, built from its parts in one place. */
export function aiVaultSessionRowId(
  executionHostId: ExecutionHostId,
  agent: AiVaultAgent,
  sessionId: string,
  filePath: string
): string {
  return `${executionHostId}:${agent}:${sessionId}:${filePath}`
}

export function finalizeSession(
  accumulator: SessionAccumulator,
  platform: NodeJS.Platform,
  options: {
    codexHome?: string | null
    executionHostId?: ExecutionHostId
    executionHostPlatform?: NodeJS.Platform | null
    titleKind?: AiVaultSessionTitleKind
  } = {}
): AiVaultSession | null {
  const sessionId = accumulator.sessionId.trim()
  if (!sessionId || accumulator.antigravitySubagent) {
    return null
  }
  const title =
    accumulator.title ||
    accumulator.fallbackTitle ||
    generatedSessionTitle(accumulator.agent, sessionId)

  const executionHostId = options.executionHostId ?? LOCAL_EXECUTION_HOST_ID

  return {
    id: aiVaultSessionRowId(executionHostId, accumulator.agent, sessionId, accumulator.filePath),
    executionHostId,
    ...(options.executionHostPlatform
      ? { executionHostPlatform: options.executionHostPlatform }
      : {}),
    agent: accumulator.agent,
    sessionId,
    title,
    ...(options.titleKind ? { titleKind: options.titleKind } : {}),
    cwd: accumulator.cwd,
    ...(accumulator.latestCwd && accumulator.latestCwd !== accumulator.cwd
      ? { latestCwd: accumulator.latestCwd }
      : {}),
    branch: accumulator.branch,
    model: accumulator.model,
    filePath: accumulator.filePath,
    codexHome: accumulator.agent === 'codex' ? (options.codexHome ?? null) : null,
    createdAt: accumulator.createdAt,
    updatedAt: accumulator.updatedAt,
    modifiedAt: accumulator.modifiedAt,
    messageCount: accumulator.messageCount,
    totalTokens: accumulator.totalTokens,
    previewMessages: accumulator.previewMessages,
    ...(accumulator.previewMessagesTruncated ? { previewMessagesTruncated: true } : {}),
    ...(accumulator.antigravityOpeningPrompt
      ? { antigravityOpeningPrompt: accumulator.antigravityOpeningPrompt }
      : {}),
    ...(accumulator.firstUserPrompt ? { firstUserPrompt: accumulator.firstUserPrompt } : {}),
    ...(accumulator.lastUserPrompt ? { lastUserPrompt: accumulator.lastUserPrompt } : {}),
    queuedMessageCount: accumulator.queuedMessageCount,
    subagentTranscriptCount: accumulator.subagentTranscriptCount,
    resumeCommand: buildAiVaultResumeCommand({
      agent: accumulator.agent,
      sessionId,
      resumeFilePath: accumulator.filePath,
      cwd: accumulator.cwd,
      platform,
      codexHome: options.codexHome
    }),
    ...(accumulator.sessionOrigin && accumulator.sessionOrigin !== 'main'
      ? { subagentSource: accumulator.sessionOrigin }
      : {}),
    subagent: null
  }
}

export function updateTimeline(accumulator: SessionAccumulator, timestamp: unknown): string | null {
  return updateTimelineMs(accumulator, timestampMs(timestamp))
}

/** Same for a timestamp already in milliseconds — re-normalizing one would scale pre-2001 dates. */
export function updateTimelineMs(accumulator: SessionAccumulator, parsed: number): string | null {
  if (!Number.isFinite(parsed)) {
    return null
  }
  const iso = new Date(parsed).toISOString()
  if (!accumulator.createdAt || parsed < accumulator.earliestTimestampMs) {
    accumulator.createdAt = iso
    accumulator.earliestTimestampMs = Math.trunc(parsed)
  }
  // ISO serialization truncates fractional milliseconds; latestTimestampMs retains them.
  if (!accumulator.updatedAt || parsed >= Math.trunc(accumulator.latestTimestampMs)) {
    accumulator.updatedAt = iso
    accumulator.latestTimestampMs = parsed
  }
  return iso
}

export function timestampIso(value: unknown): string | null {
  const parsed = timestampMs(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
}

export function updateLatestLocation(
  accumulator: SessionAccumulator,
  record: Record<string, unknown>
): void {
  // Keep the first cwd: resume lookup and history grouping depend on the session origin (#9361).
  if (accumulator.cwd === null) {
    const startCwd = extractString(record.cwd)
    if (startCwd) {
      accumulator.cwd = startCwd
    }
  }
  const timestamp = extractString(record.timestamp)
  const parsed = timestamp ? Date.parse(timestamp) : accumulator.latestTimestampMs
  if (!Number.isFinite(parsed) || parsed < accumulator.latestTimestampMs) {
    return
  }
  if (accumulator.agent === 'claude') {
    accumulator.latestCwd = extractString(record.cwd) ?? accumulator.latestCwd
  }
  const branch = extractString(record.gitBranch)
  if (branch) {
    accumulator.branch = branch
  }
}

export function sessionSortTime(session: AiVaultSession): number {
  return Date.parse(session.updatedAt ?? session.modifiedAt)
}

// Concurrent parses finish in different orders. Break activity ties before applying a session limit.
export function sortSessionsByRecency(sessions: Iterable<AiVaultSession>): AiVaultSession[] {
  return Array.from(sessions, (session) => ({
    session,
    activity: sessionSortTime(session),
    modified: Date.parse(session.modifiedAt)
  }))
    .sort((left, right) => {
      const activity = right.activity - left.activity
      if (activity !== 0) {
        return activity
      }
      return (
        right.modified - left.modified ||
        (left.session.id < right.session.id ? -1 : left.session.id > right.session.id ? 1 : 0)
      )
    })
    .map(({ session }) => session)
}

export function sessionIdFromFileName(filePath: string): string {
  const fileName = basename(filePath, extname(filePath))
  const match = fileName.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  return match?.[0] ?? fileName
}
