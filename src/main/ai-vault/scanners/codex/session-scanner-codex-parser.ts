import { readTranscriptLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'
import { waitForAiVaultScan } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { openTranscriptReadStream } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../../../native-chat/transcript-streaming/transcript-zstd-decompression'
import type {
  AiVaultSession,
  AiVaultSessionTitleKind
} from '#shared/ai-vault/contracts/ai-vault-types'
import { readCodexSessionIndexTitle } from './session-scanner-codex-title-index'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  accumulatorSessionIdentity,
  cloneSessionAccumulator,
  createAccumulator,
  finalizeSession,
  sessionIdFromFileName,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import {
  consumeCodexCompletedMessage,
  consumeCodexLegacyEventMessage,
  consumeCodexResponseMessage,
  consumeLegacyImageResponse
} from './session-scanner-codex-message-records'
import type {
  CodexUsageSnapshot,
  FileWithMtime,
  ResumableParseFinalizeOptions,
  ResumableSessionParseState,
  SessionAccumulator
} from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  addCodexUsage,
  normalizeCodexUsage,
  subtractCodexUsage
} from '../../parsing/session-scanner-token-values'
import { asRecord, extractGitBranch, extractModel } from '../../parsing/session-record-fields'
import { extractString } from '#shared/text/trimmed-string'
import { parseJsonObject } from '../../parsing/session-json-object'
import { readCodexTimelineOnlyRecord } from './session-scanner-codex-record-fast-path'
import { extractCodexSessionMetadataTitle } from './session-scanner-codex-session-meta'
import {
  readCodexNonUserOrigin,
  type CodexNonUserOrigin
} from './session-scanner-codex-non-user-origin'
export async function parseCodexSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  codexHome: string | null = null,
  executionHostId?: ExecutionHostId,
  messages?: TranscriptMessageSink
): Promise<AiVaultSession | null> {
  // readTranscriptLines decodes UTF-8 across chunk boundaries, so both streams stay binary.
  const raw = openTranscriptReadStream(file.path, {}, 'scan')
  const input = isZstdTranscriptPath(file.path) ? zstdTranscriptStream(raw) : raw
  const lines = readTranscriptLines(input)
  try {
    return await parseCodexSessionLines({
      file,
      lines,
      platform,
      codexHome,
      executionHostId,
      messages,
      titleReader: (sessionId) => readCodexSessionIndexTitle(file.path, codexHome, sessionId)
    })
  } finally {
    // An abandoned zstd decoder would keep inflating.
    input.destroy()
  }
}
export type CodexSessionParseState = {
  accumulator: SessionAccumulator
  previousTotals: CodexUsageSnapshot | null
  // Non-user origin excludes worker and internal transcripts stored alongside user sessions.
  nonUserOrigin: CodexNonUserOrigin | null
  sawSessionMeta: boolean
  inInitialContext: boolean
  historyMode: string | null
  pendingImage?: ReturnType<typeof consumeLegacyImageResponse>
  // Metadata titles outrank raw prompts; the name index wins at finalization.
  titleSource: 'meta' | 'user' | null
}
export function createCodexParseState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): CodexSessionParseState {
  return {
    accumulator: createAccumulator({
      agent: 'codex',
      file,
      sessionId: sessionIdFromFileName(file.path),
      messages
    }),
    previousTotals: null,
    nonUserOrigin: null,
    sawSessionMeta: false,
    inInitialContext: false,
    historyMode: null,
    titleSource: null
  }
}
export function cloneCodexParseState(state: CodexSessionParseState): CodexSessionParseState {
  return {
    // previousTotals snapshots are replaced, never mutated, so sharing is safe.
    ...state,
    accumulator: cloneSessionAccumulator(state.accumulator)
  }
}
function consumeCodexSessionMeta(
  state: CodexSessionParseState,
  payload: Record<string, unknown>
): void {
  const { accumulator } = state
  const origin = readCodexNonUserOrigin(payload)
  if (
    origin &&
    origin.source !== 'internal' &&
    (!origin.threadSource || origin.threadSource.toLowerCase() === 'subagent') &&
    (origin.kind === 'thread_spawn' || !origin.kind)
  ) {
    accumulator.sessionOrigin = 'codex'
    accumulator.title = origin.parentage?.agentNickname ?? origin.parentage?.agentRole ?? null
  } else if (origin) {
    state.nonUserOrigin = origin
    return
  }
  state.sawSessionMeta = true
  state.inInitialContext = true
  state.historyMode = extractString(payload.history_mode)
  const sessionId = extractString(payload.id)
  if (sessionId) {
    accumulator.sessionId = sessionId
  }
  const metadataTitle = extractCodexSessionMetadataTitle(payload)
  if (metadataTitle) {
    accumulator.title = metadataTitle
    state.titleSource = 'meta'
  }
  accumulator.cwd = extractString(payload.cwd) ?? accumulator.cwd
  accumulator.branch = extractGitBranch(payload.git) ?? accumulator.branch
}

function flushImage(
  state: CodexSessionParseState,
  next?: Record<string, unknown> | null
): string | null {
  const pending = state.pendingImage
  if (!pending) {
    return null
  }
  state.pendingImage = undefined
  const event = next?.type === 'event_msg' ? asRecord(next.payload) : null
  if (
    event?.type === 'user_message' &&
    event.message === pending.message &&
    Array.isArray(event.local_images) &&
    event.local_images.length === pending.imageCount
  ) {
    return pending.displayText
  }
  if (
    consumeCodexResponseMessage(
      state.accumulator,
      pending.payload,
      pending.timestamp,
      null,
      'previewOnly'
    )
  ) {
    state.titleSource = 'user'
  }
  return null
}

function consumeCodexRecordLine(state: CodexSessionParseState, line: string): void {
  if (state.nonUserOrigin) {
    return
  }
  const record = parseJsonObject(line)
  const matchedImageText = flushImage(state, record)
  if (!record) {
    return
  }
  const { accumulator } = state
  updateTimeline(accumulator, extractString(record.timestamp))

  const payload = asRecord(record.payload)
  // Forks may copy parent metadata later; the first session_meta defines this thread.
  if (record.type === 'session_meta' && payload && !state.sawSessionMeta) {
    consumeCodexSessionMeta(state, payload)
    return
  }

  if (record.type === 'turn_context' && payload) {
    state.inInitialContext = false
    accumulator.cwd = extractString(payload.cwd) ?? accumulator.cwd
    const model = extractModel(payload)
    if (model) {
      accumulator.model = model
    }
    return
  }

  if (!payload) {
    return
  }

  if (record.type === 'response_item') {
    if (state.historyMode === 'paginated') {
      return
    }
    state.pendingImage = consumeLegacyImageResponse(accumulator, payload, record.timestamp)
    if (state.pendingImage) {
      return
    }
    const initialCwd = state.inInitialContext ? accumulator.cwd : null
    if (consumeCodexResponseMessage(accumulator, payload, record.timestamp, initialCwd)) {
      state.titleSource = 'user'
    }
    return
  }

  if (record.type !== 'event_msg') {
    return
  }

  if (payload.type === 'thread_settings_applied') {
    // A resume can change folders before the next turn. Forks may carry their parent's settings.
    if (payload.thread_id == null || payload.thread_id === accumulator.sessionId) {
      accumulator.cwd = extractString(asRecord(payload.thread_settings)?.cwd) ?? accumulator.cwd
    }
    return
  }

  if (state.historyMode === 'paginated' && payload.type === 'item_completed') {
    if (consumeCodexCompletedMessage(accumulator, payload, record.timestamp)) {
      state.titleSource = 'user'
    }
    return
  }

  if (payload.type === 'user_message' || payload.type === 'agent_message') {
    state.inInitialContext = false
    if (consumeCodexLegacyEventMessage(accumulator, payload, record.timestamp, matchedImageText)) {
      state.titleSource = 'user'
    }
    return
  }

  if (payload.type !== 'token_count') {
    return
  }

  const info = asRecord(payload.info)
  if (!info) {
    return
  }
  const totalUsage = normalizeCodexUsage(info.total_token_usage)
  const lastUsage = normalizeCodexUsage(info.last_token_usage)
  let delta: CodexUsageSnapshot | null = null
  if (totalUsage) {
    delta = subtractCodexUsage(totalUsage, state.previousTotals)
    state.previousTotals = totalUsage
  } else if (lastUsage) {
    delta = lastUsage
    state.previousTotals = state.previousTotals
      ? addCodexUsage(state.previousTotals, lastUsage)
      : lastUsage
  }
  if (delta) {
    accumulator.totalTokens += delta.totalTokens
  }
  const model = extractModel(payload)
  if (model) {
    accumulator.model = model
  }
}

async function finalizeCodexParseState(
  state: CodexSessionParseState,
  platform: NodeJS.Platform,
  args: {
    codexHome: string | null
    titleReader?: (sessionId: string) => Promise<string | null>
    signal?: AbortSignal
    executionHostId?: ExecutionHostId
    executionHostPlatform?: NodeJS.Platform | null
  }
): Promise<AiVaultSession | null> {
  if (state.nonUserOrigin) {
    return null
  }
  // Finalize a snapshot: the live state keeps accumulating appended lines.
  const snapshot = cloneCodexParseState(state)
  flushImage(snapshot)
  // Recheck the signature-cached index: a title can arrive after the transcript stops growing.
  let titleKind: AiVaultSessionTitleKind =
    snapshot.titleSource === 'meta' && snapshot.accumulator.title ? 'named' : 'fallback'
  if (snapshot.sawSessionMeta) {
    const indexedTitle = await waitForAiVaultScan(
      Promise.resolve(args.titleReader?.(snapshot.accumulator.sessionId)),
      args.signal
    )
    if (indexedTitle) {
      snapshot.accumulator.title = indexedTitle
      titleKind = 'named'
    }
  }
  return finalizeSession(snapshot.accumulator, platform, {
    titleKind,
    codexHome: args.codexHome,
    executionHostId: args.executionHostId,
    executionHostPlatform: args.executionHostPlatform
  })
}

export function codexResumeStateFromParseState(
  state: CodexSessionParseState,
  codexHome: string | null,
  titleReader: (sessionId: string) => Promise<string | null>
): ResumableSessionParseState {
  return {
    consumeLine: (line) => consumeCodexRecordLine(state, line),
    consumeLineBytes: (line) => {
      const timelineOnlyRecord = readCodexTimelineOnlyRecord(
        line,
        state.accumulator.messages.active && state.historyMode !== 'paginated'
      )
      if (timelineOnlyRecord) {
        flushImage(state)
        updateTimeline(state.accumulator, timelineOnlyRecord.timestamp)
      } else {
        consumeCodexRecordLine(state, line.toString('utf8'))
      }
    },
    shouldStop: () => state.nonUserOrigin !== null,
    identity: () => accumulatorSessionIdentity(state.accumulator),
    clone: () =>
      codexResumeStateFromParseState(cloneCodexParseState(state), codexHome, titleReader),
    touchFile: (file) => {
      state.accumulator.modifiedAt = file.modifiedAt
    },
    finalize: (platform, options?: ResumableParseFinalizeOptions) =>
      finalizeCodexParseState(state, platform, { codexHome, titleReader, ...options })
  }
}

async function parseCodexSessionLines(args: {
  file: FileWithMtime
  lines: AsyncIterable<string> | Iterable<string>
  platform: NodeJS.Platform
  codexHome: string | null
  executionHostId?: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
  titleReader?: (sessionId: string) => Promise<string | null>
  messages?: TranscriptMessageSink
}): Promise<AiVaultSession | null> {
  const state = createCodexParseState(args.file, args.messages)
  for await (const line of args.lines) {
    consumeCodexRecordLine(state, line)
    if (state.nonUserOrigin) {
      return null
    }
  }
  return finalizeCodexParseState(state, args.platform, {
    codexHome: args.codexHome,
    titleReader: args.titleReader,
    executionHostId: args.executionHostId,
    executionHostPlatform: args.executionHostPlatform
  })
}
