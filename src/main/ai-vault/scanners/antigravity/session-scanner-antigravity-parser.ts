import { basename, dirname, join } from 'node:path'
import {
  remoteSessionContentLines,
  type RemoteSessionContent
} from '../../transcripts/remote-session-content-lines'
import {
  consumeCompleteJsonlLines,
  noteTranscriptSourceFailure
} from '../../parsing/session-scanner-jsonl-reader'
import {
  MAX_SESSION_TRANSCRIPT_RECORD_BYTES,
  type SkippedTranscriptRecord
} from '../../transcripts/session-transcript-record-budget'
import { wslGatedReaddir } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  accumulatorFoldResumeState,
  createAccumulator,
  timestampIso,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionText } from '../../parsing/session-scanner-messages'
import {
  antigravityConversationIdFromTranscriptPath,
  compareAntigravityChunkFileNames,
  isAntigravityChunkFileName,
  isAntigravityChunkTranscriptPath
} from './session-scanner-antigravity-paths'
import { antigravityHistoryPromptHash } from './antigravity-history-prompt'
import type {
  FileWithMtime,
  ResumableSessionParseState,
  SessionAccumulator
} from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../parsing/session-json-object'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'

type ParserSessionOptions = {
  executionHostId?: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
}

export async function parseAntigravitySessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal,
  onSkippedRecords?: (records: SkippedTranscriptRecord[]) => void
): Promise<AiVaultSession | null> {
  const state = createAntigravitySessionResumeState(file, messages)
  const chunkPaths = isAntigravityChunkTranscriptPath(file.path)
    ? await listAntigravityChunkPaths(file.path, signal)
    : [file.path]
  const skippedRecords: SkippedTranscriptRecord[] = []
  for (const chunkPath of chunkPaths) {
    throwIfAiVaultScanCancelled(signal)
    const read = await consumeCompleteJsonlLines({
      path: chunkPath,
      start: 0,
      onLine: (line) => state.consumeLine(line),
      drain: messages?.drain ? () => messages.drain!() : undefined,
      signal
    })
    if (read.skippedRecords.length > 0) {
      skippedRecords.push(...read.skippedRecords)
    }
    if (read.trailingPartialLine) {
      state.consumeLine(read.trailingPartialLine)
    }
  }
  if (skippedRecords.length > 0) {
    onSkippedRecords?.(skippedRecords)
  }
  return state.finalize(platform)
}

async function listAntigravityChunkPaths(
  anchorPath: string,
  signal?: AbortSignal
): Promise<string[]> {
  const seriesDir = dirname(anchorPath)
  let entries
  try {
    entries = await wslGatedReaddir(seriesDir, 'scan', signal)
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    noteTranscriptSourceFailure(error)
    throw error
  }
  const names = entries
    .filter((entry) => entry.isFile() && isAntigravityChunkFileName(entry.name))
    .map((entry) => entry.name)
    .sort(compareAntigravityChunkFileNames)
  if (!names.includes(basename(anchorPath))) {
    // Let the subsequent stream open raise the real ENOENT source failure.
    return [anchorPath]
  }
  return names.map((name) => join(seriesDir, name))
}

export async function parseAntigravitySessionContent(
  file: FileWithMtime,
  content: RemoteSessionContent,
  platform: NodeJS.Platform = process.platform,
  options: ParserSessionOptions = {},
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  return parseAntigravitySessionLines({
    file,
    lines: remoteSessionContentLines(content, signal),
    platform,
    options
  })
}

export function createAntigravitySessionResumeState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): ResumableSessionParseState {
  const sessionId = antigravityConversationIdFromTranscriptPath(file.path) ?? ''
  // Transcripts lack cwd/model; enrich cwd conservatively from history rather than unstable binary stores.
  // Transcript-derived titles come from the opening prompt; named titles come from conversation_metadata.json.
  return accumulatorFoldResumeState(
    createAccumulator({ agent: 'antigravity', file, sessionId, messages }),
    consumeAntigravityRecordLine,
    'fallback'
  )
}

async function parseAntigravitySessionLines(args: {
  file: FileWithMtime
  lines: AsyncIterable<string> | Iterable<string>
  platform: NodeJS.Platform
  options?: ParserSessionOptions
  messages?: TranscriptMessageSink
}): Promise<AiVaultSession | null> {
  const state = createAntigravitySessionResumeState(args.file, args.messages)
  for await (const line of args.lines) {
    state.consumeLine(line)
  }
  return state.finalize(args.platform, args.options)
}

function consumeAntigravityRecordLine(accumulator: SessionAccumulator, line: string): void {
  if (Buffer.byteLength(line) > MAX_SESSION_TRANSCRIPT_RECORD_BYTES) {
    return
  }
  const record = parseJsonObject(line)
  if (!record) {
    return
  }

  updateTimeline(accumulator, record.created_at)
  const source = extractString(record.source)
  const type = extractString(record.type)
  const content = extractString(record.content)

  if (
    (source === 'USER_EXPLICIT' || source === 'USER') &&
    (type === 'USER_INPUT' || type === 'REQUEST')
  ) {
    const request = extractAntigravityUserRequest(content ?? '')
    if (!request) {
      return
    }
    accumulator.messageCount++
    if (accumulator.antigravityOpeningPrompt === undefined) {
      const hash = antigravityHistoryPromptHash(request)
      accumulator.antigravityOpeningPrompt = hash
        ? { hash, timestamp: timestampIso(record.created_at) }
        : null
    }
    accumulator.title ??= normalizeTitleText(request)
    addSessionText(accumulator, { role: 'user', text: request, timestamp: record.created_at })
    return
  }

  if (source === 'MODEL' && type === 'PLANNER_RESPONSE' && content) {
    accumulator.messageCount++
    addSessionText(accumulator, {
      role: 'assistant',
      text: content,
      timestamp: record.created_at
    })
  }
}

function extractAntigravityUserRequest(content: string): string | null {
  const opener = '<USER_REQUEST>'
  const startIndex = content.indexOf(opener)
  if (startIndex === -1) {
    return extractString(content)
  }
  const bodyStart = startIndex + opener.length
  const endIndex = content.indexOf('</USER_REQUEST>', bodyStart)
  return extractString(
    endIndex === -1 ? content.slice(bodyStart) : content.slice(bodyStart, endIndex)
  )
}
