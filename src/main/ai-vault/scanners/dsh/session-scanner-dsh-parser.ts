import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { dshSessionIdFromFilePath } from '../../../../shared/dsh-session-log'
import {
  decodeDshTranscriptEvent,
  isSupportedDshSessionVersion
} from '../../../dsh/dsh-session-transcript'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import {
  accumulatorSessionIdentity,
  cloneSessionAccumulator,
  createAccumulator,
  finalizeSession,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { consumeCompleteJsonlLines } from '../../parsing/session-scanner-jsonl-reader'
import { addSessionText } from '../../parsing/session-scanner-messages'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type {
  FileWithMtime,
  ResumableSessionParseState,
  SessionAccumulator
} from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import type { SkippedTranscriptRecord } from '../../transcripts/session-transcript-record-budget'

const RELEVANT_PREFIX_TYPES = [
  '"type":"session"',
  '"type": "session"',
  '"type":"session/title"',
  '"type": "session/title"',
  '"type":"user/message"',
  '"type": "user/message"',
  '"type":"assistant/message"',
  '"type": "assistant/message"'
]

function lineBytesNeedDecode(line: Buffer): boolean {
  const head = line.subarray(0, Math.min(line.length, 160)).toString('utf8')
  return RELEVANT_PREFIX_TYPES.some((marker) => head.includes(marker))
}

function buildDshResumeState(
  accumulator: SessionAccumulator,
  initial: { sawHeader: boolean; unsupportedOrSubagent: boolean; lineIndex: number }
): ResumableSessionParseState {
  let sawHeader = initial.sawHeader
  let unsupportedOrSubagent = initial.unsupportedOrSubagent
  let lineIndex = initial.lineIndex

  const consumeLine = (line: string): void => {
    if (unsupportedOrSubagent) {
      return
    }
    const event = decodeDshTranscriptEvent(line, `dsh-line-${++lineIndex}`)
    if (!event) {
      return
    }
    if (event.kind === 'header') {
      sawHeader = true
      if (!isSupportedDshSessionVersion(event.header.version) || event.header.subagent) {
        unsupportedOrSubagent = true
        return
      }
      if (event.header.id) {
        accumulator.sessionId = event.header.id
      }
      if (event.header.cwd) {
        accumulator.cwd = event.header.cwd
      }
      if (event.header.createdAt !== null) {
        updateTimeline(accumulator, event.header.createdAt)
      }
      return
    }
    if (event.timestamp !== null) {
      updateTimeline(accumulator, event.timestamp)
    }
    if (event.kind === 'title') {
      const normalized = normalizeTitleText(event.title)
      if (normalized) {
        if (event.isFallback) {
          accumulator.fallbackTitle ??= normalized
        } else {
          accumulator.title = normalized
        }
      }
      return
    }
    if (event.kind === 'user') {
      accumulator.messageCount++
      if (!accumulator.fallbackTitle) {
        accumulator.fallbackTitle = normalizeTitleText(event.text)
      }
      addSessionText(accumulator, {
        role: 'user',
        text: event.text,
        timestamp: event.timestamp
      })
      return
    }
    if (event.kind === 'assistant') {
      if (event.model) {
        accumulator.model = event.model
      }
      accumulator.totalTokens += event.totalTokens
      if (event.text) {
        accumulator.messageCount++
        addSessionText(accumulator, {
          role: 'assistant',
          text: event.text,
          timestamp: event.timestamp
        })
      }
    }
  }

  return {
    consumeLine,
    consumeLineBytes(line: Buffer) {
      if (unsupportedOrSubagent || !lineBytesNeedDecode(line)) {
        return
      }
      consumeLine(line.toString('utf8'))
    },
    shouldStop: () => unsupportedOrSubagent,
    identity: () => accumulatorSessionIdentity(accumulator),
    clone: () =>
      buildDshResumeState(cloneSessionAccumulator(accumulator), {
        sawHeader,
        unsupportedOrSubagent,
        lineIndex
      }),
    touchFile(file) {
      accumulator.modifiedAt = file.modifiedAt
    },
    finalize(platform, options) {
      if (!sawHeader || unsupportedOrSubagent) {
        return null
      }
      return finalizeSession(cloneSessionAccumulator(accumulator), platform, options)
    }
  }
}

export function createDshSessionResumeState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): ResumableSessionParseState {
  const sessionId = dshSessionIdFromFilePath(file.path)
  return buildDshResumeState(createAccumulator({ agent: 'dsh', file, sessionId, messages }), {
    sawHeader: false,
    unsupportedOrSubagent: false,
    lineIndex: 0
  })
}

/** Parses a DSH JSONL or concatenated-Zstandard session log into a Session History row. */
export async function parseDshSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal,
  onSkippedRecords?: (records: SkippedTranscriptRecord[]) => void
): Promise<AiVaultSession | null> {
  const state = createDshSessionResumeState(file, messages)
  const drain = messages?.drain
  try {
    const read = await consumeCompleteJsonlLines({
      path: file.path,
      start: 0,
      onLine: (line) => state.consumeLine(line),
      onLineBytes: (line) => state.consumeLineBytes?.(line),
      drain: drain ? () => drain() : undefined,
      shouldStop: () => state.shouldStop?.() === true,
      signal
    })
    if (read.skippedRecords.length > 0) {
      onSkippedRecords?.(read.skippedRecords)
    }
    if (read.trailingPartialLine && !state.shouldStop?.()) {
      state.consumeLine(read.trailingPartialLine)
    }
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (
      error instanceof WslTranscriptFsError ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      throw error
    }
    // Tolerate a torn trailing zstd frame after a valid header, keeping committed records.
  }
  return state.finalize(platform)
}
