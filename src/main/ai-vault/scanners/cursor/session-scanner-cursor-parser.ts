import {
  remoteSessionContentLines,
  type RemoteSessionContent
} from '../../transcripts/remote-session-content-lines'
import { openTranscriptReadStream } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  consumeStreamingSessionLines,
  readStreamingSessionFile
} from '../../parsing/session-scanner-jsonl-reader'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  FileWithMtime,
  ResumableSessionParseState,
  SessionAccumulator
} from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  accumulatorFoldResumeState,
  createAccumulator,
  sessionIdFromFileName,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import { asRecord } from '../../parsing/session-record-fields'
import { extractContentText } from '../../parsing/session-scanner-text-normalization'
import {
  isGrokNonPromptUserRecord,
  stripGrokUserQueryEnvelope
} from '../grok/session-scanner-grok-user-text'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../parsing/session-json-object'

type ParserSessionOptions = {
  executionHostId?: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
}

export async function parseCursorSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  return readStreamingSessionFile({
    stream: openTranscriptReadStream(file.path, { encoding: 'utf-8' }, 'scan', signal),
    signal,
    read: (lines) => parseCursorSessionLines({ file, lines, platform, messages, signal })
  })
}

export async function parseCursorSessionContent(
  file: FileWithMtime,
  content: RemoteSessionContent,
  platform: NodeJS.Platform = process.platform,
  options: ParserSessionOptions = {},
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  return parseCursorSessionLines({
    file,
    lines: remoteSessionContentLines(content, signal),
    platform,
    options,
    signal
  })
}

function consumeCursorRecordLine(accumulator: SessionAccumulator, line: string): void {
  const record = parseJsonObject(line)
  if (!record) {
    return
  }
  updateTimeline(accumulator, extractString(record.timestamp))
  const role = extractString(record.role)
  if (role === 'user' || role === 'assistant') {
    const rawContent = asRecord(record.message)?.content ?? record.content
    if (
      accumulator.agent === 'grok' &&
      role === 'user' &&
      isGrokNonPromptUserRecord(record, rawContent)
    ) {
      return
    }
    accumulator.messageCount++
    const content = role === 'user' ? unwrapCursorUserContent(rawContent) : rawContent
    if (role === 'user') {
      accumulator.title ??= extractContentText(content)
    }
    addSessionContent(accumulator, role, content, record.timestamp)
  }
}

function stripLeadingTimestampTag(text: string): string {
  const trimmed = text.trimStart()
  const match = /^<timestamp>[\s\S]*?<\/timestamp>\s*/i.exec(trimmed)
  return match ? trimmed.slice(match[0].length) : text
}

function unwrapCursorUserText(text: string): string {
  return stripLeadingTimestampTag(stripGrokUserQueryEnvelope(text))
}

function unwrapCursorUserContent(content: unknown): unknown {
  if (typeof content === 'string') {
    return unwrapCursorUserText(content)
  }
  if (!Array.isArray(content)) {
    return content
  }
  return content.map((item) => {
    if (typeof item === 'string') {
      return unwrapCursorUserText(item)
    }
    const record = asRecord(item)
    if (!record) {
      return item
    }
    if (typeof record.text === 'string') {
      return { ...record, text: unwrapCursorUserText(record.text) }
    }
    if (typeof record.content === 'string') {
      return { ...record, content: unwrapCursorUserText(record.content) }
    }
    return item
  })
}

export function createCursorSessionResumeState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink,
  agent: 'cursor' | 'grok' = 'cursor'
): ResumableSessionParseState {
  return accumulatorFoldResumeState(
    createAccumulator({
      agent,
      file,
      sessionId: sessionIdFromFileName(file.path),
      messages
    }),
    consumeCursorRecordLine
  )
}

async function parseCursorSessionLines(args: {
  file: FileWithMtime
  lines: AsyncIterable<string> | Iterable<string>
  platform: NodeJS.Platform
  options?: ParserSessionOptions
  messages?: TranscriptMessageSink
  signal?: AbortSignal
}): Promise<AiVaultSession | null> {
  const state = createCursorSessionResumeState(args.file, args.messages)
  await consumeStreamingSessionLines({
    lines: args.lines,
    onLine: (line) => state.consumeLine(line),
    shouldStop: args.messages?.shouldStop,
    signal: args.signal
  })
  return state.finalize(args.platform, args.options)
}
