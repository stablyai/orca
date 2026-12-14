import { waitForAiVaultScan } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { basename } from 'node:path'
import { wslGatedReadFile } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { kiroTranscriptPathForMetadata } from '../../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  createAccumulator,
  finalizeSession,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import { consumeCompleteJsonlLines } from '../../parsing/session-scanner-jsonl-reader'
import type { FileWithMtime, SessionAccumulator } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import type { SkippedTranscriptRecord } from '../../transcripts/session-transcript-record-budget'
import { arrayValue, asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../parsing/session-json-object'
import {
  extractContentText,
  normalizeTitleText
} from '../../parsing/session-scanner-text-normalization'

type ParserSessionOptions = {
  executionHostId?: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
  messages?: TranscriptMessageSink
}

// Kiro CLI chat uses flat metadata/transcript pairs; ACP V3 and task subdirectories have separate stores.
const KIRO_SESSION_FILE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i

export function isKiroSessionMetadataPath(filePath: string): boolean {
  return KIRO_SESSION_FILE_PATTERN.test(basename(filePath))
}

/** Translate Kiro kind/data blocks into preview content blocks. */
function toPreviewBlocks(content: unknown): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = []
  for (const value of arrayValue(content)) {
    const block = asRecord(value)
    const data = block?.data
    switch (block?.kind) {
      case 'text':
        if (typeof data === 'string' && data) {
          blocks.push({ type: 'text', text: data })
        }
        break
      case 'json':
        blocks.push({ type: 'text', text: JSON.stringify(data) })
        break
      case 'toolUse': {
        const tool = asRecord(data)
        blocks.push({ type: 'tool_use', name: extractString(tool?.name), input: tool?.input })
        break
      }
      case 'toolResult':
        blocks.push({ type: 'tool_result', content: toPreviewBlocks(asRecord(data)?.content) })
        break
      default:
        break
    }
  }
  return blocks
}

function consumeKiroTranscriptLine(accumulator: SessionAccumulator, line: string): void {
  const record = parseJsonObject(line)
  const data = asRecord(record?.data)
  if (!record || !data) {
    return
  }
  const content = toPreviewBlocks(data.content)
  switch (record.kind) {
    case 'Prompt': {
      const timestamp = asRecord(data.meta)?.timestamp
      updateTimeline(accumulator, timestamp)
      accumulator.messageCount++
      if (!accumulator.title && !accumulator.fallbackTitle) {
        accumulator.fallbackTitle = extractContentText(content)
      }
      addSessionContent(accumulator, 'user', content, timestamp)
      break
    }
    case 'AssistantMessage':
      accumulator.messageCount++
      addSessionContent(accumulator, 'assistant', content)
      break
    case 'ToolResults':
      addSessionContent(accumulator, 'tool', content)
      break
    default:
      break
  }
}

/** Exclude child sessions reached through their parent. */
export function listedKiroMetadata(metadataContent: string): Record<string, unknown> | null {
  const metadata = parseJsonObject(metadataContent)
  return metadata &&
    !extractString(metadata.parent_session_id) &&
    !extractString(metadata.parentSessionId)
    ? metadata
    : null
}

function createKiroAccumulator(
  file: FileWithMtime,
  metadataContent: string,
  messages?: TranscriptMessageSink
): SessionAccumulator | null {
  const metadata = listedKiroMetadata(metadataContent)
  if (!metadata) {
    return null
  }
  const accumulator = createAccumulator({
    agent: 'kiro',
    file,
    // The scanner only admits UUID file names, so the basename is the safe resume id.
    sessionId: basename(file.path, '.json'),
    messages
  })
  accumulator.cwd = extractString(metadata.cwd)
  accumulator.title = normalizeTitleText(extractString(metadata.title) ?? '') || null
  const state = asRecord(metadata.session_state)
  accumulator.model = extractString(
    asRecord(asRecord(state?.rts_model_state)?.model_info)?.model_id
  )
  updateTimeline(accumulator, metadata.created_at)
  updateTimeline(accumulator, metadata.updated_at)
  return accumulator
}

export async function parseKiroSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  onSkippedRecords?: (records: SkippedTranscriptRecord[]) => void,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  const accumulator = createKiroAccumulator(
    file,
    await waitForAiVaultScan(wslGatedReadFile(file.path, 'utf-8', 'scan', signal), signal),
    messages
  )
  if (!accumulator) {
    return null
  }
  try {
    // Stream transcripts because embedded tool output can be megabytes.
    const { trailingPartialLine, skippedRecords } = await consumeCompleteJsonlLines({
      path: kiroTranscriptPathForMetadata(file.path),
      start: 0,
      signal,
      drain: () => messages?.drain?.() ?? Promise.resolve(),
      onLine: (line) => consumeKiroTranscriptLine(accumulator, line)
    })
    onSkippedRecords?.(skippedRecords)
    // Accept complete final records without a newline; malformed partial writes are ignored by the parser.
    if (trailingPartialLine) {
      consumeKiroTranscriptLine(accumulator, trailingPartialLine)
    }
  } catch (error) {
    // Metadata precedes the first turn, so a missing transcript is a valid empty session; other errors propagate.
    if (error instanceof WslTranscriptFsError || !isMissingPathError(error)) {
      throw error
    }
  }
  return finalizeSession(accumulator, platform)
}

/** Remote/whole-content form: `transcriptLines` is null when the transcript is absent. */
export async function parseKiroSessionContent(
  file: FileWithMtime,
  metadataContent: string,
  transcriptLines: Iterable<string> | AsyncIterable<string> | null,
  platform: NodeJS.Platform = process.platform,
  options: ParserSessionOptions = {}
): Promise<AiVaultSession | null> {
  const accumulator = createKiroAccumulator(file, metadataContent, options.messages)
  if (!accumulator) {
    return null
  }
  if (transcriptLines) {
    for await (const line of transcriptLines) {
      consumeKiroTranscriptLine(accumulator, line)
    }
  }
  return finalizeSession(accumulator, platform, options)
}

function isMissingPathError(error: unknown): boolean {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : null
  return code === 'ENOENT' || code === 'ENOTDIR'
}
