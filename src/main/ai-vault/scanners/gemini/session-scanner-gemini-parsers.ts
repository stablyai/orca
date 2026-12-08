import { readStreamedSessionDocument } from '../../transcripts/session-document-stream'
import { remoteSessionContentLines } from '../../transcripts/remote-session-content-lines'
import { openTranscriptReadStream } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { createInterface } from 'node:readline'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  FileWithMtime,
  ResumableParseFinalizeOptions,
  ResumableSessionParseState,
  SessionAccumulator
} from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  accumulatorFoldResumeState,
  cloneSessionAccumulator,
  createAccumulator,
  finalizeSession,
  sessionIdFromFileName,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import { arrayValue, asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import { ownRetainedString } from '../../../../shared/text/own-retained-string'
import { parseJsonObject } from '../../parsing/session-json-object'
import { extractContentText } from '../../parsing/session-scanner-text-normalization'
import { tokenTotal } from '../../parsing/session-scanner-token-values'

export async function parseGeminiSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  if (file.path.endsWith('.jsonl')) {
    return parseGeminiJsonlSessionFile(file, platform, messages)
  }

  return parseGeminiSessionDocument(
    file,
    openTranscriptReadStream(file.path, {}, 'scan'),
    platform,
    {},
    signal,
    messages
  )
}

export async function parseGeminiSessionContent(
  file: FileWithMtime,
  content: string,
  platform: NodeJS.Platform = process.platform,
  options: ResumableParseFinalizeOptions = {},
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  if (file.path.endsWith('.jsonl')) {
    return parseGeminiJsonlSessionLines({
      file,
      lines: remoteSessionContentLines(content, signal),
      platform,
      options
    })
  }
  return parseGeminiJsonSessionContent(file, content, platform, options)
}

function parseGeminiJsonSessionContent(
  file: FileWithMtime,
  content: string,
  platform: NodeJS.Platform,
  options: ResumableParseFinalizeOptions = {},
  messages?: TranscriptMessageSink
): AiVaultSession | null {
  const record = asRecord(JSON.parse(content) as unknown)
  if (!record) {
    return null
  }
  const accumulator = createAccumulator({
    agent: 'gemini',
    file,
    sessionId: extractString(record.sessionId) ?? sessionIdFromFileName(file.path),
    messages
  })
  updateTimeline(accumulator, extractString(record.startTime))
  updateTimeline(accumulator, extractString(record.lastUpdated))
  for (const message of arrayValue(record.messages)) {
    consumeGeminiMessage(accumulator, asRecord(message))
  }
  return finalizeSession(accumulator, platform, options)
}

export async function parseGeminiJsonlSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform,
  messages?: TranscriptMessageSink
): Promise<AiVaultSession | null> {
  const lines = createInterface({
    input: openTranscriptReadStream(file.path, { encoding: 'utf-8' }, 'scan'),
    crlfDelay: Infinity
  })
  return parseGeminiJsonlSessionLines({ file, lines, platform, messages })
}

/** What was counted for the latest message: Gemini 0.7x rewrites it under its id as its tool calls
 *  progress, so a repeat replaces the earlier copy's tokens and adds only text it lacked. */
type GeminiLatestMessage = { id: string; tokens: number; hasText: boolean } | null

function consumeGeminiJsonlRecordLine(
  accumulator: SessionAccumulator,
  line: string,
  latest: { current: GeminiLatestMessage }
): void {
  const record = parseJsonObject(line)
  if (!record) {
    return
  }
  const setRecord = asRecord(record.$set)
  if (setRecord) {
    updateTimeline(accumulator, extractString(setRecord.lastUpdated))
    return
  }
  const sessionId = extractString(record.sessionId)
  if (sessionId) {
    accumulator.sessionId = sessionId
  }
  updateTimeline(accumulator, extractString(record.startTime))
  updateTimeline(accumulator, extractString(record.lastUpdated))
  const id = extractString(record.id)
  const earlier = id !== null && latest.current?.id === id ? latest.current : null
  const hasText = extractContentText(record.content) !== null
  if (id !== null && earlier) {
    updateTimeline(accumulator, extractString(record.timestamp))
    const tokens = tokenTotal(record.tokens)
    accumulator.totalTokens += tokens - earlier.tokens
    if (hasText && !earlier.hasText && record.type === 'gemini') {
      addSessionContent(accumulator, 'assistant', record.content, record.timestamp)
    }
    latest.current = { id, tokens, hasText: earlier.hasText || hasText }
    return
  }
  consumeGeminiMessage(accumulator, record)
  if (id !== null) {
    latest.current = {
      id,
      tokens: record.type === 'gemini' ? tokenTotal(record.tokens) : 0,
      hasText
    }
  }
}

function geminiJsonlFold(
  accumulator: SessionAccumulator,
  latest: GeminiLatestMessage
): ResumableSessionParseState {
  const state = { current: latest }
  return {
    ...accumulatorFoldResumeState(accumulator, (fold, line) =>
      consumeGeminiJsonlRecordLine(fold, line, state)
    ),
    clone: () => geminiJsonlFold(cloneSessionAccumulator(accumulator), state.current)
  }
}

// Only JSONL is resumable; legacy Gemini documents are rewritten and require a whole-file read.
export function createGeminiJsonlSessionResumeState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): ResumableSessionParseState {
  return geminiJsonlFold(
    createAccumulator({
      agent: 'gemini',
      file,
      sessionId: sessionIdFromFileName(file.path),
      messages
    }),
    null
  )
}

export async function parseGeminiJsonlSessionLines(args: {
  file: FileWithMtime
  lines: AsyncIterable<string> | Iterable<string>
  platform: NodeJS.Platform
  options?: ResumableParseFinalizeOptions
  messages?: TranscriptMessageSink
}): Promise<AiVaultSession | null> {
  const state = createGeminiJsonlSessionResumeState(args.file, args.messages)
  for await (const line of args.lines) {
    state.consumeLine(line)
  }
  return state.finalize(args.platform, args.options)
}

/** Gemini 0.7x opens a session with its own context as a user turn, naming the workspace folder. */
export function geminiSessionContext(
  record: Record<string, unknown>
): { cwd: string | null } | null {
  const text =
    record.type === 'user' ? extractString(asRecord(arrayValue(record.content)[0])?.text) : null
  if (!text?.startsWith('<session_context>')) {
    return null
  }
  return { cwd: /\*\*Workspace Directories:\*\*\s*\n\s*- (.+)/.exec(text)?.[1]?.trim() || null }
}

export function consumeGeminiMessage(
  accumulator: SessionAccumulator,
  record: Record<string, unknown> | null
): void {
  if (!record) {
    return
  }
  updateTimeline(accumulator, extractString(record.timestamp))
  if (record.type === 'user') {
    const context = geminiSessionContext(record)
    if (context) {
      accumulator.cwd ??= context.cwd ? ownRetainedString(context.cwd) : null
      return
    }
    accumulator.messageCount++
    accumulator.title ??= extractContentText(record.content)
    addSessionContent(accumulator, 'user', record.content, record.timestamp)
    return
  }
  if (record.type === 'gemini') {
    accumulator.messageCount++
    addSessionContent(accumulator, 'assistant', record.content, record.timestamp)
    const model = extractString(record.model)
    if (model && model !== accumulator.model) {
      accumulator.model = ownRetainedString(model)
    }
    accumulator.totalTokens += tokenTotal(record.tokens)
  }
}

export async function parseGeminiSessionDocument(
  file: FileWithMtime,
  bytes: AsyncIterable<Buffer>,
  platform: NodeJS.Platform,
  options: ResumableParseFinalizeOptions,
  signal?: AbortSignal,
  messages?: TranscriptMessageSink
): Promise<AiVaultSession | null> {
  const parsed = await readStreamedSessionDocument({
    bytes,
    arrayKey: 'messages',
    fields: ['sessionId', 'startTime', 'lastUpdated'],
    create: () => {
      messages?.reset?.()
      return createAccumulator({
        agent: 'gemini',
        file,
        sessionId: sessionIdFromFileName(file.path),
        messages
      })
    },
    consume: (state, value) => consumeGeminiMessage(state, asRecord(value)),
    signal,
    drain: () => messages?.drain?.() ?? Promise.resolve()
  })
  if (!parsed) {
    return null
  }
  const { record, state: accumulator } = parsed
  accumulator.sessionId = extractString(record.sessionId) ?? sessionIdFromFileName(file.path)
  updateTimeline(accumulator, extractString(record.startTime))
  updateTimeline(accumulator, extractString(record.lastUpdated))
  return finalizeSession(accumulator, platform, options)
}
