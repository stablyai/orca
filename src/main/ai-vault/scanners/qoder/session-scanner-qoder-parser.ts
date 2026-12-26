import {
  consumeStreamingSessionLines,
  readStreamingSessionFile
} from '../../parsing/session-scanner-jsonl-reader'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { openTranscriptReadStream } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  accumulatorSessionIdentity,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import {
  cloneClaudeSessionParseState,
  consumeClaudeSessionRecord,
  createClaudeSessionParseState,
  finalizeClaudeSessionParseState,
  type ClaudeSessionParseState
} from '../claude/session-scanner-primary-parsers'
import { asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../parsing/session-json-object'
import type { FileWithMtime, ResumableSessionParseState } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'

function createQoderState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): ClaudeSessionParseState {
  const state = createClaudeSessionParseState(file, messages)
  state.accumulator.agent = 'qoder'
  return state
}

function consumeQoderLine(state: ClaudeSessionParseState, line: string): void {
  // Qoder 1.1.64 shares Claude's turns, titles and tool blocks, with extra startup records.
  const record = parseJsonObject(line)
  if (!record) {
    return
  }
  const message = asRecord(record.message)
  if (message && Array.isArray(message.content)) {
    const content = message.content.filter((block) => asRecord(block)?.type === 'text')
    consumeClaudeSessionRecord(state, { ...record, message: { ...message, content } })
  } else {
    consumeClaudeSessionRecord(state, record)
  }
  if (
    record.type === 'workspace-directories' &&
    !state.accumulator.cwd &&
    Array.isArray(record.directories)
  ) {
    state.accumulator.cwd = extractString(record.directories[0])
  }
  if (record.type === 'runtime-config') {
    state.accumulator.model = extractString(record.model) ?? state.accumulator.model
    updateTimeline(state.accumulator, record.timestamp)
  }
}

function resumeState(state: ClaudeSessionParseState): ResumableSessionParseState {
  return {
    consumeLine: (line) => consumeQoderLine(state, line),
    identity: () => accumulatorSessionIdentity(state.accumulator),
    clone: () => resumeState(cloneClaudeSessionParseState(state)),
    touchFile: (file) => {
      state.accumulator.modifiedAt = file.modifiedAt
    },
    finalize: (platform, options) => finalizeClaudeSessionParseState(state, platform, options)
  }
}

export function createQoderSessionResumeState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): ResumableSessionParseState {
  return resumeState(createQoderState(file, messages))
}

export async function parseQoderSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  const state = createQoderState(file, messages)
  return readStreamingSessionFile({
    stream: openTranscriptReadStream(file.path, { encoding: 'utf-8' }, 'scan', signal),
    signal,
    read: async (lines) => {
      await consumeStreamingSessionLines({
        lines,
        onLine: (line) => consumeQoderLine(state, line),
        shouldStop: () => messages?.shouldStop?.(state.accumulator.sessionId) ?? false,
        signal
      })
      return finalizeClaudeSessionParseState(state, platform, { signal })
    }
  })
}
