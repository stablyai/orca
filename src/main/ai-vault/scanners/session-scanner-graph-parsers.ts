import { waitForAiVaultScan } from '../scan-lifecycle/ai-vault-scan-cancellation'
import { rovoSessionCwd, rovoRoleFromKind } from './session-scanner-rovo-metadata'
export { rovoSessionCwd, rovoRoleFromKind } from './session-scanner-rovo-metadata'
import { foldOmpTranscriptTitle, type OmpTranscriptTitle } from './omp/session-scanner-omp-title'
import { isOmpWrittenRecord } from './omp/session-scanner-omp-written-record'
import {
  remoteSessionContentLines,
  type RemoteSessionContent
} from '../transcripts/remote-session-content-lines'
import {
  openTranscriptReadStream,
  wslGatedReadFile
} from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { basename, dirname } from 'node:path'
import { createInterface } from 'node:readline'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { rovoTranscriptPathForMetadata } from '../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { withOmpSubagentTranscriptCount } from './omp/session-scanner-omp-subagent-transcripts'
import type {
  FileWithMtime,
  ResumableSessionParseState,
  SessionAccumulator
} from '../session-scanner-types'
import type { TranscriptMessageSink } from '../transcripts/session-transcript-consumers'
import {
  accumulatorSessionIdentity,
  cloneSessionAccumulator,
  createAccumulator,
  finalizeSession,
  sessionIdFromFileName,
  updateTimeline
} from '../parsing/session-scanner-accumulator'
import { addSessionContent } from '../parsing/session-scanner-messages'
import { arrayValue, firstString, asRecord } from '../parsing/session-record-fields'
import { extractString } from '../../../shared/text/trimmed-string'
import { parseJsonObject } from '../parsing/session-json-object'
import { readJsonObjectIfExists } from '../discovery/session-json-file'
import {
  extractContentText,
  extractMessageText
} from '../parsing/session-scanner-text-normalization'
import { tokenTotal } from '../parsing/session-scanner-token-values'

type ParserSessionOptions = {
  executionHostId?: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
}

export async function parseRovoSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  const parsed: unknown = JSON.parse(
    await waitForAiVaultScan(wslGatedReadFile(file.path, 'utf-8', 'scan', signal), signal)
  )
  const metadata = asRecord(parsed)
  if (!metadata) {
    return null
  }
  const accumulator = createAccumulator({
    agent: 'rovo',
    file,
    sessionId: basename(dirname(file.path)),
    messages
  })
  accumulator.title = firstString(metadata, ['title', 'name', 'summary'])
  accumulator.cwd = rovoSessionCwd(metadata)
  updateTimeline(
    accumulator,
    extractString(metadata.created_at) ?? extractString(metadata.createdAt)
  )
  updateTimeline(
    accumulator,
    extractString(metadata.updated_at) ?? extractString(metadata.updatedAt)
  )

  const contextPath = rovoTranscriptPathForMetadata(file.path)
  const context = await waitForAiVaultScan(readJsonObjectIfExists(contextPath, signal), signal)
  if (context) {
    for (const message of arrayValue(context.messages)) {
      consumeRovoSessionContext(accumulator, { messages: [message] })
      await waitForAiVaultScan(messages?.drain?.() ?? Promise.resolve(), signal)
    }
    for (const entry of arrayValue(context.message_history)) {
      consumeRovoSessionContext(accumulator, { message_history: [entry] })
      await waitForAiVaultScan(messages?.drain?.() ?? Promise.resolve(), signal)
    }
  }

  return finalizeSession(accumulator, platform)
}

export function consumeRovoSessionContext(
  accumulator: SessionAccumulator,
  context: Record<string, unknown>
): void {
  for (const message of arrayValue(context.messages)) {
    const record = asRecord(message)
    const role = extractString(record?.role)
    if (role === 'user' || role === 'assistant') {
      accumulator.messageCount++
      updateTimeline(accumulator, extractString(record?.timestamp))
      if (role === 'user') {
        accumulator.title ??= extractContentText(record?.content)
      }
      addSessionContent(accumulator, role, record?.content, record?.timestamp)
    }
  }

  for (const historyEntry of arrayValue(context.message_history)) {
    consumeRovoHistoryEntry(accumulator, asRecord(historyEntry))
  }
}

export function consumeRovoHistoryEntry(
  accumulator: SessionAccumulator,
  record: Record<string, unknown> | null
): void {
  if (!record) {
    return
  }
  updateTimeline(accumulator, extractString(record.timestamp))
  const role = extractString(record.role) ?? rovoRoleFromKind(record.kind)
  if (role !== 'user' && role !== 'assistant') {
    return
  }
  const content = rovoTextParts(arrayValue(record.parts), role)
  if (content.length === 0) {
    return
  }
  accumulator.messageCount++
  if (role === 'user') {
    accumulator.title ??= extractContentText(content)
  }
  addSessionContent(accumulator, role, content, record.timestamp)
}

function rovoTextParts(parts: unknown[], role: 'user' | 'assistant'): string[] {
  const textParts: string[] = []
  for (const part of parts) {
    const record = asRecord(part)
    if (!record) {
      continue
    }
    const kind = extractString(record.part_kind)
    if (role === 'user' && kind !== 'user-prompt' && kind !== 'text') {
      continue
    }
    if (role === 'assistant' && kind !== 'text') {
      continue
    }
    const text =
      typeof record.content === 'string'
        ? record.content
        : typeof record.text === 'string'
          ? record.text
          : null
    if (text !== null) {
      textParts.push(text)
    }
  }
  return textParts
}

export type MessageGraphAgent = 'openclaw' | 'pi' | 'omp' | 'prime-agent'

export async function parseMessageGraphSessionFile(
  agent: MessageGraphAgent,
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink
): Promise<AiVaultSession | null> {
  const input = openTranscriptReadStream(file.path, { encoding: 'utf-8' }, 'scan')
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    return await parseMessageGraphSessionLines({ agent, file, lines, platform, messages })
  } finally {
    // readline.close() leaves its input open; destroy the gated stream after parse failures too.
    lines.close()
    input.destroy()
  }
}

export async function parseMessageGraphSessionContent(
  agent: MessageGraphAgent,
  file: FileWithMtime,
  content: RemoteSessionContent,
  platform: NodeJS.Platform = process.platform,
  options: ParserSessionOptions = {},
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  return parseMessageGraphSessionLines({
    agent,
    file,
    lines: remoteSessionContentLines(content, signal),
    platform,
    options
  })
}

type MessageGraphParseState = {
  accumulator: SessionAccumulator
  persistedTitle: OmpTranscriptTitle | null
}

function consumeMessageGraphRecordLine(state: MessageGraphParseState, line: string): void {
  const { accumulator } = state
  const record = parseJsonObject(line)
  if (!record) {
    return
  }
  if (accumulator.agent === 'pi' && isOmpWrittenRecord(record)) {
    accumulator.agent = 'omp'
  }
  updateTimeline(accumulator, extractString(record.timestamp))
  // Pi and OMP persist names apart from the prompt, so the first prompt is only a fallback.
  const persistsTitle = accumulator.agent === 'pi' || accumulator.agent === 'omp'
  // Pi clears its name with an empty session_info, falling back to the first prompt.
  const piNameCleared =
    accumulator.agent === 'pi' && record.type === 'session_info' && !extractString(record.name)
  state.persistedTitle = piNameCleared ? null : foldOmpTranscriptTitle(state.persistedTitle, record)
  if (persistsTitle) {
    accumulator.title = state.persistedTitle?.title ?? null
  }
  if (record.type === 'session') {
    const sessionId = extractString(record.id)
    if (sessionId) {
      accumulator.sessionId = sessionId
    }
    accumulator.cwd = extractString(record.cwd) ?? accumulator.cwd
    return
  }
  if (record.type === 'model_change') {
    // Read model changes before the first assistant reply; Pi and OMP spell the key differently.
    accumulator.model =
      extractString(record.modelId) ?? extractString(record.model) ?? accumulator.model
    return
  }
  if (record.type !== 'message') {
    return
  }
  const message = asRecord(record.message)
  const role = extractString(message?.role)
  if (role === 'user' || role === 'assistant') {
    accumulator.messageCount++
    if (role === 'user') {
      if (persistsTitle) {
        accumulator.fallbackTitle ??= extractMessageText(message)
      } else {
        accumulator.title ??= extractMessageText(message)
      }
    } else {
      accumulator.model = extractString(message?.model) ?? accumulator.model
      accumulator.totalTokens += tokenTotal(message?.usage)
    }
    addSessionContent(accumulator, role, message?.content, record.timestamp, {
      messageId: accumulator.agent === 'omp' ? extractString(record.id) : undefined
    })
  }
}

export function createMessageGraphSessionResumeState(
  agent: MessageGraphAgent,
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): ResumableSessionParseState {
  const state = createMessageGraphResumeState({
    accumulator: createAccumulator({
      agent,
      file,
      sessionId: sessionIdFromFileName(file.path),
      messages
    }),
    persistedTitle: null
  })
  return withOmpSubagentTranscriptCount(state, file.path)
}

function createMessageGraphResumeState(state: MessageGraphParseState): ResumableSessionParseState {
  return {
    consumeLine: (line) => consumeMessageGraphRecordLine(state, line),
    identity: () => accumulatorSessionIdentity(state.accumulator),
    clone: () =>
      createMessageGraphResumeState({
        accumulator: cloneSessionAccumulator(state.accumulator),
        persistedTitle: state.persistedTitle
      }),
    touchFile: (file) => {
      state.accumulator.modifiedAt = file.modifiedAt
    },
    finalize: (platform, options) =>
      finalizeSession(cloneSessionAccumulator(state.accumulator), platform, options)
  }
}

async function parseMessageGraphSessionLines(args: {
  agent: MessageGraphAgent
  file: FileWithMtime
  lines: AsyncIterable<string> | Iterable<string>
  platform: NodeJS.Platform
  options?: ParserSessionOptions
  messages?: TranscriptMessageSink
}): Promise<AiVaultSession | null> {
  const state = createMessageGraphSessionResumeState(args.agent, args.file, args.messages)
  for await (const line of args.lines) {
    state.consumeLine(line)
  }
  return state.finalize(args.platform, args.options)
}
