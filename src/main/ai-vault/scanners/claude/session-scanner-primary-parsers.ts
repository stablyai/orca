import { readTranscriptLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'
import { openTranscriptReadStream } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { claudeProjectBuckets, claudeTranscriptBucketName } from './claude-project-dir-encoding'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isKnownHarnessInjectedUserTurnText } from '../../../../shared/agent-session/journal/harness-injected-user-turns'
import { normalizePromptField } from '../../../../shared/agent-status/contracts/agent-status-field-normalization'
import type {
  FileWithMtime,
  ResumableSessionParseState,
  SessionAccumulator
} from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  accumulatorSessionIdentity,
  cloneSessionAccumulator,
  createAccumulator,
  finalizeSession,
  sessionIdFromFileName,
  updateLatestLocation,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import {
  claudeParseStateSnapshot,
  readClaudeParseStateSnapshot
} from './session-scanner-claude-resume-snapshot'
import { countSubagentTranscripts } from './session-scanner-subagent-transcripts'
import { claudeHarnessTurnPreview, claudeHarnessTurnTitle } from './claude-harness-turn-title'
import { asRecord } from '../../parsing/session-record-fields'
import { claudeResponseUsageDelta, type ClaudeUsageTokens } from './claude-response-usage'
import {
  extractMessageText,
  normalizeTitleText
} from '../../parsing/session-scanner-text-normalization'
import { extractString } from '../../../../shared/text/trimmed-string'
import { readJsonObjectMembers } from '../../parsing/session-json-object'
import {
  CLAUDE_SYNTHETIC_METADATA_FIELDS,
  CLAUDE_SYNTHETIC_MODEL,
  CLAUDE_SYNTHETIC_PRESENCE_FIELDS,
  claudeMessageWithoutSyntheticText
} from '../../../../shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'

type ParserSessionOptions = {
  signal?: AbortSignal
  executionHostId?: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
}

export type ClaudeSessionParseState = {
  accumulator: SessionAccumulator
  metaTitle: string | null
  generatedTitle: string | null
  firstUserTitle: string | null
  afterLocalCommandCaveat: boolean
  forked: boolean
  pendingBucket: string | null
  // Usage already counted per recent response; one response spans several lines.
  responseUsage: Map<string, ClaudeUsageTokens>
}

export function createClaudeSessionParseState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): ClaudeSessionParseState {
  return {
    accumulator: createAccumulator({
      agent: 'claude',
      file,
      sessionId: sessionIdFromFileName(file.path),
      messages
    }),
    metaTitle: null,
    generatedTitle: null,
    firstUserTitle: null,
    afterLocalCommandCaveat: false,
    forked: false,
    pendingBucket: claudeTranscriptBucketName(file.path),
    responseUsage: new Map()
  }
}

export function cloneClaudeSessionParseState(
  state: ClaudeSessionParseState
): ClaudeSessionParseState {
  return {
    ...state,
    accumulator: cloneSessionAccumulator(state.accumulator),
    responseUsage: new Map(state.responseUsage)
  }
}

// Every top-level field consumeClaudeSessionRecord reads; keep in sync when it reads another.
const CLAUDE_RECORD_FIELDS: ReadonlySet<string> = new Set([
  'type',
  'sessionId',
  'timestamp',
  'cwd',
  'gitBranch',
  'customTitle',
  'aiTitle',
  'agentName',
  'operation',
  'content',
  'lastPrompt',
  'isMeta',
  'requestId',
  'sessions',
  'message',
  ...CLAUDE_SYNTHETIC_METADATA_FIELDS
])

// Tool results and attachments can parse to ~20x their size; listing never reads them (#42921).
export function consumeClaudeSessionLine(state: ClaudeSessionParseState, line: string): void {
  const members = readJsonObjectMembers(line, CLAUDE_RECORD_FIELDS)
  if (!members) {
    return
  }
  const record: Record<string, unknown> = {}
  try {
    for (const [key, raw] of members) {
      if (key !== 'message' && !CLAUDE_SYNTHETIC_METADATA_FIELDS.has(key)) {
        record[key] = JSON.parse(raw)
      }
    }
    const message = members.get('message')
    // Other record types, such as api-request-blob, carry whole API requests here.
    if (message !== undefined && (record.type === 'user' || record.type === 'assistant')) {
      record.message = JSON.parse(message)
    }
    // Only `<synthetic>` assistant rows need error/command flags; avoid parsing large payloads on ordinary rows.
    if (record.type === 'assistant' && asRecord(record.message)?.model === CLAUDE_SYNTHETIC_MODEL) {
      for (const key of CLAUDE_SYNTHETIC_METADATA_FIELDS) {
        const raw = members.get(key)
        if (raw !== undefined) {
          record[key] = CLAUDE_SYNTHETIC_PRESENCE_FIELDS.has(key)
            ? raw !== 'null'
              ? true
              : null
            : raw.length > 256
              ? true
              : JSON.parse(raw)
        }
      }
    }
  } catch {
    return
  }
  consumeClaudeSessionRecord(state, record)
}

export function consumeClaudeSessionRecord(
  state: ClaudeSessionParseState,
  record: Record<string, unknown>
): void {
  const { accumulator, pendingBucket } = state

  accumulator.sessionId = extractString(record.sessionId) ?? accumulator.sessionId
  updateTimeline(accumulator, extractString(record.timestamp))
  // /cd moves the file. The first matching cwd wins even when later shell paths encode identically.
  if (accumulator.agent === 'claude' && pendingBucket && record.cwd !== accumulator.cwd) {
    const cwd = extractString(record.cwd)
    if (cwd && claudeProjectBuckets(cwd).has(pendingBucket)) {
      accumulator.cwd = cwd
      state.pendingBucket = null
    }
  }
  updateLatestLocation(accumulator, record)

  if (record.type === 'custom-title') {
    accumulator.title = normalizeTitleText(extractString(record.customTitle) ?? '')
    return
  }

  if (record.type === 'ai-title') {
    const title = normalizeTitleText(extractString(record.aiTitle) ?? '')
    if (title) {
      state.generatedTitle = title
    }
    return
  }

  // Claude Code's lineage record; /clear, launches and compaction add links that are not forks.
  if (record.type === 'derived-from') {
    state.forked =
      Array.isArray(record.sessions) &&
      record.sessions.some((source) => asRecord(source)?.via === 'fork')
    return
  }

  if (record.type === 'agent-name' && !state.generatedTitle) {
    state.metaTitle ??= normalizeTitleText(extractString(record.agentName) ?? '')
    return
  }

  if (record.type === 'queue-operation') {
    // Track recoverable queued content separately from turns; uncounted empty enqueues can make removals undercount.
    if (record.operation === 'enqueue' && (extractString(record.content)?.trim().length ?? 0) > 0) {
      accumulator.queuedMessageCount++
    } else if (record.operation === 'remove' || record.operation === 'dequeue') {
      accumulator.queuedMessageCount = Math.max(0, accumulator.queuedMessageCount - 1)
    }
    return
  }

  if (record.type === 'last-prompt') {
    const prompt = normalizePromptField(record.lastPrompt)
    if (prompt) {
      accumulator.lastUserPrompt = prompt
    }
    return
  }

  if (record.type === 'user') {
    accumulator.messageCount++
    const title = extractMessageText(record.message)
    // Known injected tags may lack isMeta; custom tags must remain real prompts rather than fallback titles.
    const isHarnessTurn = title != null && isKnownHarnessInjectedUserTurnText(title)
    const isMetaUserTurn = record.isMeta === true || isHarnessTurn
    const content = asRecord(record.message)?.content
    addSessionContent(accumulator, 'user', content, record.timestamp, {
      seedFirstUserPrompt: !isMetaUserTurn,
      ...(isHarnessTurn
        ? { displayContent: claudeHarnessTurnPreview(content) }
        : isMetaUserTurn
          ? { displayContent: '' }
          : {})
    })
    // A caveat precedes local commands (/clear, /model) and bash-mode input, which name nothing.
    const followsLocalCommandCaveat = state.afterLocalCommandCaveat
    state.afterLocalCommandCaveat = isHarnessTurn && title.startsWith('<local-command-caveat')
    if (!title) {
      return
    }
    if (!isMetaUserTurn) {
      state.firstUserTitle ??= title
    } else if (!isHarnessTurn) {
      state.metaTitle ??= title
    } else if (!followsLocalCommandCaveat && state.metaTitle === null) {
      // Raw text keeps command args and envelope bodies that the 96-character title cuts off.
      state.metaTitle = claudeHarnessTurnTitle(typeof content === 'string' ? content : title)
    }
    return
  }

  if (record.type === 'assistant') {
    const stripped = claudeMessageWithoutSyntheticText(record)
    if (!stripped) {
      return
    }
    accumulator.messageCount++
    const message = asRecord(stripped.message)
    addSessionContent(accumulator, 'assistant', message?.content, record.timestamp)
    const model = extractString(message?.model)
    if (model && model !== CLAUDE_SYNTHETIC_MODEL) {
      accumulator.model = model
    }
    accumulator.totalTokens += claudeResponseUsageDelta(state.responseUsage, record, message)
  }
}

export async function finalizeClaudeSessionParseState(
  state: ClaudeSessionParseState,
  platform: NodeJS.Platform,
  options: ParserSessionOptions = {}
): Promise<AiVaultSession | null> {
  // Detach previews so later appends cannot mutate a published session.
  const snapshot = cloneClaudeSessionParseState(state)
  // Explicit custom titles win, then generated names, real prompts and injected-context fallbacks.
  snapshot.accumulator.fallbackTitle =
    snapshot.generatedTitle ??
    snapshot.accumulator.fallbackTitle ??
    snapshot.firstUserTitle ??
    snapshot.metaTitle
  // Count only on the transcript-owning host; runtime hosts stamp identity after parsing, while SSH walks supply counts.
  const ownsTranscriptDisk =
    !options.executionHostId || options.executionHostId === LOCAL_EXECUTION_HOST_ID
  if (ownsTranscriptDisk) {
    snapshot.accumulator.subagentTranscriptCount = await countSubagentTranscripts(
      snapshot.accumulator.filePath,
      options.signal
    )
  }
  // A rename (custom-title) or Claude's generated name is the session's own; prompts and metadata are stand-ins.
  const titleKind = snapshot.accumulator.title || snapshot.generatedTitle ? 'named' : 'fallback'
  const session = finalizeSession(snapshot.accumulator, platform, { ...options, titleKind })
  return session && snapshot.forked ? { ...session, forkedTranscript: true } : session
}

export function createClaudeSessionResumeState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): ResumableSessionParseState {
  return resumeState(createClaudeSessionParseState(file, messages))
}

/** A resume state rebuilt from a persisted snapshot, or null when the snapshot is unusable. */
export function restoreClaudeSessionResumeState(
  file: FileWithMtime,
  messages: TranscriptMessageSink,
  snapshot: unknown
): ResumableSessionParseState | null {
  const state = readClaudeParseStateSnapshot(snapshot, file.path, messages)
  return state ? resumeState(state) : null
}

function resumeState(state: ClaudeSessionParseState): ResumableSessionParseState {
  return {
    consumeLine: (line) => consumeClaudeSessionLine(state, line),
    identity: () => accumulatorSessionIdentity(state.accumulator),
    clone: () => resumeState(cloneClaudeSessionParseState(state)),
    touchFile: (file) => {
      state.accumulator.modifiedAt = file.modifiedAt
    },
    snapshot: () => claudeParseStateSnapshot(state),
    finalize: (platform, options) => finalizeClaudeSessionParseState(state, platform, options)
  }
}

export async function parseClaudeSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink
): Promise<AiVaultSession | null> {
  const lines = readTranscriptLines(
    openTranscriptReadStream(file.path, { encoding: 'utf-8' }, 'scan')
  )
  return parseClaudeSessionLines({ file, lines, platform, messages })
}

async function parseClaudeSessionLines(args: {
  file: FileWithMtime
  lines: AsyncIterable<string> | Iterable<string>
  platform: NodeJS.Platform
  options?: ParserSessionOptions
  messages?: TranscriptMessageSink
}): Promise<AiVaultSession | null> {
  const state = createClaudeSessionParseState(args.file, args.messages)
  for await (const line of args.lines) {
    consumeClaudeSessionLine(state, line)
  }
  return finalizeClaudeSessionParseState(state, args.platform, args.options)
}
