import { StringDecoder } from 'node:string_decoder'
import {
  remoteSessionContentLines,
  type RemoteSessionContent
} from '../../transcripts/remote-session-content-lines'
import { consumeCompleteJsonlLines } from '../../parsing/session-scanner-jsonl-reader'
import {
  MAX_SESSION_TRANSCRIPT_RECORD_BYTES,
  type SkippedTranscriptRecord
} from '../../transcripts/session-transcript-record-budget'
import { openTranscriptReadStream } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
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
import { isRegularAntigravityChunkFile, listAntigravityChunkPaths } from './antigravity-chunk-fs'
import {
  antigravityConversationIdFromTranscriptPath,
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
import { stripAntigravityOrcaContextPrefix } from '../../../../shared/agent-session/view/messages/antigravity-orca-context-prefix'
import { SYSTEM_MESSAGE_PREAMBLE } from '../../../../shared/agent-session/view/messages/antigravity-task-notice-parser'
import { unwrapAntigravityAssistantEchoText } from '../../../../shared/agent-session/view/messages/antigravity-task-notice-echo-display-text'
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
  const chunked = isAntigravityChunkTranscriptPath(file.path)
  const chunkPaths = chunked ? await listAntigravityChunkPaths(file.path, signal) : [file.path]
  if (chunkPaths === null) {
    return null
  }
  const skippedRecords: SkippedTranscriptRecord[] = []
  for (const chunkPath of chunkPaths) {
    throwIfAiVaultScanCancelled(signal)
    if (chunked && !(await isRegularAntigravityChunkFile(chunkPath, signal))) {
      return null
    }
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

  // Only step 0 is a dispatch: a transcript missing its start can open on a later notice.
  accumulator.antigravitySubagent ??=
    !record.step_index &&
    source === 'SYSTEM' &&
    type === 'SYSTEM_MESSAGE' &&
    content?.startsWith(SYSTEM_MESSAGE_PREAMBLE) === true

  if (
    (source === 'USER_EXPLICIT' || source === 'USER') &&
    (type === 'USER_INPUT' || type === 'REQUEST')
  ) {
    accumulator.antigravitySubagent = false
    const request = extractAntigravityUserRequest(content ?? '')
    if (!request) {
      return
    }
    if (accumulator.antigravityOpeningPrompt === undefined) {
      const hash = antigravityHistoryPromptHash(request)
      accumulator.antigravityOpeningPrompt = hash
        ? { hash, timestamp: timestampIso(record.created_at) }
        : null
    }
    const text = stripAntigravityOrcaContextPrefix(request)
    if (!text) {
      return
    }
    accumulator.messageCount++
    accumulator.title ??= normalizeTitleText(text)
    addSessionText(accumulator, { role: 'user', text, timestamp: record.created_at })
    return
  }

  if (source === 'MODEL' && type === 'PLANNER_RESPONSE' && content) {
    const cleaned = unwrapAntigravityAssistantEchoText(content)
    const text = cleaned === undefined ? content : cleaned
    if (text) {
      accumulator.messageCount++
      addSessionText(accumulator, {
        role: 'assistant',
        text,
        timestamp: record.created_at
      })
    }
  }
}

function extractAntigravityUserRequest(content: string): string | null {
  const opener = '<USER_REQUEST>'
  const startIndex = content.indexOf(opener)
  if (startIndex === -1) {
    return extractString(content)
  }
  const bodyStart = startIndex + opener.length
  const closerIndex = content.lastIndexOf('</USER_REQUEST>')
  const endIndex = closerIndex >= bodyStart ? closerIndex : -1
  return extractString(
    endIndex === -1 ? content.slice(bodyStart) : content.slice(bodyStart, endIndex)
  )
}

const MAX_OPENING_PROMPT_READ_BYTES = 256 * 1024

/** Read at most a bounded 256 KiB prefix through the first user prompt for legacy prompt-only history. */
function handleOpeningPromptError(
  error: unknown,
  signal: AbortSignal | undefined,
  onError: (() => void) | undefined
): undefined {
  throwIfAiVaultScanCancelled(signal)
  if (
    (error instanceof Error && error.name === 'AbortError') ||
    error instanceof WslTranscriptFsError
  ) {
    throw error
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'EISDIR') {
    onError?.()
  }
  return undefined
}

export async function readAntigravityOpeningPrompt(
  filePath: string,
  signal?: AbortSignal,
  onError?: () => void
): Promise<AiVaultSession['antigravityOpeningPrompt']> {
  let targetPath = filePath
  if (isAntigravityChunkTranscriptPath(filePath)) {
    try {
      const chunkPaths = await listAntigravityChunkPaths(filePath, signal)
      if (!chunkPaths || chunkPaths.length === 0) {
        return undefined
      }
      targetPath = chunkPaths[0]
      if (!(await isRegularAntigravityChunkFile(targetPath, signal))) {
        return undefined
      }
    } catch (error) {
      return handleOpeningPromptError(error, signal, onError)
    }
  }
  throwIfAiVaultScanCancelled(signal)
  const stream = openTranscriptReadStream(
    targetPath,
    { start: 0, end: MAX_OPENING_PROMPT_READ_BYTES - 1 },
    'scan',
    signal
  )
  const decoder = new StringDecoder('utf8')
  let bytesRead = 0
  let carry = ''
  let linesRead = 0
  const extractLine = (
    line: string
  ): { done: boolean; opening?: AiVaultSession['antigravityOpeningPrompt'] } => {
    linesRead += 1
    const record = parseJsonObject(line)
    const source = record ? extractString(record.source) : null
    const type = record ? extractString(record.type) : null
    const isUser =
      (source === 'USER_EXPLICIT' || source === 'USER') &&
      (type === 'USER_INPUT' || type === 'REQUEST')
    const request = isUser
      ? extractAntigravityUserRequest(extractString(record!.content) ?? '')
      : null
    if (request) {
      const hash = antigravityHistoryPromptHash(request)
      return {
        done: true,
        opening: hash ? { hash, timestamp: timestampIso(record!.created_at) } : undefined
      }
    }
    return { done: linesRead >= 128 }
  }
  try {
    for await (const raw of stream) {
      throwIfAiVaultScanCancelled(signal)
      const chunk = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw
      const remaining = MAX_OPENING_PROMPT_READ_BYTES - bytesRead
      if (remaining <= 0) {
        break
      }
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
      bytesRead += slice.length
      carry += decoder.write(slice)
      let newlineIndex = carry.indexOf('\n')
      while (newlineIndex !== -1) {
        const line = carry.slice(0, newlineIndex)
        carry = carry.slice(newlineIndex + 1)
        const parsed = extractLine(line)
        if (parsed.done) {
          return parsed.opening
        }
        newlineIndex = carry.indexOf('\n')
      }
      if (bytesRead >= MAX_OPENING_PROMPT_READ_BYTES) {
        break
      }
    }
    carry += decoder.end()
    if (carry.length > 0 && linesRead < 128) {
      return extractLine(carry).opening
    }
    return undefined
  } catch (error) {
    return handleOpeningPromptError(error, signal, onError)
  } finally {
    stream.destroy()
  }
}
