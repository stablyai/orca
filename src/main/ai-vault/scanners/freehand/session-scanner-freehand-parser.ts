import { basename, dirname, join } from 'node:path'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  extractFreehandMessageRecords,
  stripFreehandContextBlock
} from '../../../../shared/agent-hook-listener/providers/freehand/freehand-session-files'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { extractString } from '../../../../shared/text/trimmed-string'
import { wslGatedReadFile } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { waitForAiVaultScan } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import {
  createAccumulator,
  finalizeSession,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionText } from '../../parsing/session-scanner-messages'
import { asRecord } from '../../parsing/session-record-fields'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { numberValue } from '../../parsing/session-scanner-token-values'
import type { FileWithMtime } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  parseFreehandTranscriptMessages,
  transcriptHasUsableMessages
} from './session-scanner-freehand-transcript'

type FreehandSessionSidecars = {
  configJson?: string | null
  metaJson?: string | null
  journalJsonl?: string | null
  transcriptJson?: string | null
  messagesJson?: string | null
}

async function readOptionalFile(filePath: string, signal?: AbortSignal): Promise<string | null> {
  try {
    return await waitForAiVaultScan(wslGatedReadFile(filePath, 'utf-8', 'scan', signal), signal)
  } catch (error) {
    if (!(error instanceof WslTranscriptFsError) && isDefinitiveAbsence(error)) {
      return null
    }
    // Propagate transient I/O or WSL errors so the parse cache never stores an incomplete session.
    throw error
  }
}

function parseJsonRecord(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) {
    return null
  }
  try {
    return asRecord(JSON.parse(raw))
  } catch {
    return null
  }
}

function normalizeEpochTimestamp(value: unknown): number | string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Freehand journal `ts` and messages `time` are Unix epoch seconds.
    return value > 0 && value < 1e12 ? Math.round(value * 1000) : value
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim()
  }
  return null
}

function journalHasUsableMessages(journalJsonl: string | null): boolean {
  if (!journalJsonl) {
    return false
  }
  for (const rawLine of journalJsonl.split(/\r?\n/)) {
    if (!rawLine.trim()) {
      continue
    }
    const entry = parseJsonRecord(rawLine)
    if (!entry) {
      continue
    }
    const kind = extractString(entry.kind)
    if (kind === 'user' && entry.context_only !== true) {
      const rawText = extractString(entry.text)
      if (rawText && stripFreehandContextBlock(rawText)) {
        return true
      }
    } else if (kind === 'assistant' && extractString(entry.text)) {
      return true
    }
  }
  return false
}

export async function parseFreehandSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  const sessionDir = dirname(file.path)
  const [sessionRaw, configJson, metaJson, journalJsonl] = await Promise.all([
    waitForAiVaultScan(wslGatedReadFile(file.path, 'utf-8', 'scan', signal), signal),
    readOptionalFile(join(sessionDir, 'config.json'), signal),
    readOptionalFile(join(sessionDir, '.state', 'meta.json'), signal),
    readOptionalFile(join(sessionDir, 'log', 'journal.jsonl'), signal)
  ])
  const hasJournalMessages = journalHasUsableMessages(journalJsonl)
  const transcriptJson = hasJournalMessages
    ? null
    : await readOptionalFile(join(sessionDir, 'transcript.json'), signal)
  const messagesJson =
    hasJournalMessages || transcriptHasUsableMessages(transcriptJson)
      ? null
      : await readOptionalFile(join(sessionDir, 'messages.json'), signal)

  return parseFreehandSessionContent(
    file,
    sessionRaw,
    { configJson, metaJson, journalJsonl, transcriptJson, messagesJson },
    platform,
    messages
  )
}

export function parseFreehandSessionContent(
  file: FileWithMtime,
  sessionRaw: string,
  sidecars: FreehandSessionSidecars = {},
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink
): AiVaultSession | null {
  const sessionRecord = parseJsonRecord(sessionRaw)
  if (!sessionRecord) {
    return null
  }
  const sessionDir = dirname(file.path)
  const sessionId = extractString(sessionRecord.id) ?? basename(sessionDir)
  if (!sessionId) {
    return null
  }

  const configRecord = parseJsonRecord(sidecars.configJson)
  const metaRecord = parseJsonRecord(sidecars.metaJson)

  const accumulator = createAccumulator({
    agent: 'freehand',
    file,
    sessionId,
    messages
  })
  accumulator.cwd =
    extractString(sessionRecord.cwd) ??
    extractString(configRecord?.workdir) ??
    extractString(sessionRecord.project)
  accumulator.model = extractString(configRecord?.model)
  accumulator.title = normalizeTitleText(extractString(sessionRecord.title) ?? '') || null
  updateTimeline(accumulator, normalizeEpochTimestamp(sessionRecord.created))

  let journalTokens = 0
  let sawJournalMessages = false
  let sawTranscriptMessages = false
  let sawFallbackMessages = false

  if (sidecars.journalJsonl) {
    for (const rawLine of sidecars.journalJsonl.split(/\r?\n/)) {
      if (!rawLine.trim()) {
        continue
      }
      const entry = parseJsonRecord(rawLine)
      if (!entry) {
        continue
      }
      const ts = normalizeEpochTimestamp(entry.ts)
      if (ts !== null) {
        updateTimeline(accumulator, ts)
      }
      const kind = extractString(entry.kind)
      if (kind === 'model_call') {
        const callModel = extractString(entry.model)
        if (callModel) {
          accumulator.model = callModel
        }
        journalTokens += numberValue(entry.input_tokens) + numberValue(entry.output_tokens)
        continue
      }
      if (kind === 'user' && entry.context_only !== true) {
        const rawText = extractString(entry.text)
        const text = rawText ? stripFreehandContextBlock(rawText) : ''
        if (text) {
          sawJournalMessages = true
          const titleCandidate = normalizeTitleText(text)
          if (titleCandidate) {
            accumulator.title ??= titleCandidate
          }
          accumulator.messageCount += 1
          addSessionText(accumulator, { role: 'user', text, timestamp: ts })
        }
        continue
      }
      if (kind === 'assistant') {
        const text = extractString(entry.text)
        if (text) {
          sawJournalMessages = true
          accumulator.messageCount += 1
          addSessionText(accumulator, { role: 'assistant', text, timestamp: ts })
        }
      }
    }
  }

  if (!sawJournalMessages && sidecars.transcriptJson) {
    for (const { role, text } of parseFreehandTranscriptMessages(sidecars.transcriptJson)) {
      if (role === 'user') {
        const titleCandidate = normalizeTitleText(text)
        if (titleCandidate) {
          accumulator.title ??= titleCandidate
        }
      }
      sawTranscriptMessages = true
      accumulator.messageCount += 1
      addSessionText(accumulator, { role, text, timestamp: null })
    }
  }

  if (!sawJournalMessages && !sawTranscriptMessages && sidecars.messagesJson) {
    try {
      const records = extractFreehandMessageRecords(JSON.parse(sidecars.messagesJson))
      if (records) {
        for (const item of records) {
          const entry = asRecord(item)
          const rawText = entry ? extractString(entry.text) : null
          const text = rawText ? stripFreehandContextBlock(rawText) : ''
          if (!text) {
            continue
          }
          const ts = normalizeEpochTimestamp(entry?.time)
          if (ts !== null) {
            updateTimeline(accumulator, ts)
          }
          const titleCandidate = normalizeTitleText(text)
          if (titleCandidate) {
            accumulator.title ??= titleCandidate
          }
          sawFallbackMessages = true
          accumulator.messageCount += 1
          addSessionText(accumulator, { role: 'user', text, timestamp: ts })
        }
      }
    } catch {
      // Ignore malformed messages.json sidecars.
    }
  }

  const metaTokens = metaRecord
    ? numberValue(metaRecord.input_tokens) + numberValue(metaRecord.output_tokens)
    : 0
  accumulator.totalTokens = metaTokens > 0 ? metaTokens : journalTokens

  // Skip empty placeholder directories created before the first message.
  if (accumulator.messageCount === 0 && !accumulator.title) {
    return null
  }

  const finalized = finalizeSession(accumulator, platform)
  if (!finalized) {
    return null
  }
  const logFilePath = sawJournalMessages
    ? join(sessionDir, 'log', 'journal.jsonl')
    : sawTranscriptMessages
      ? join(sessionDir, 'transcript.json')
      : sawFallbackMessages
        ? join(sessionDir, 'messages.json')
        : sidecars.journalJsonl !== null && sidecars.journalJsonl !== undefined
          ? join(sessionDir, 'log', 'journal.jsonl')
          : sidecars.transcriptJson !== null && sidecars.transcriptJson !== undefined
            ? join(sessionDir, 'transcript.json')
            : sidecars.messagesJson !== null && sidecars.messagesJson !== undefined
              ? join(sessionDir, 'messages.json')
              : null
  return { ...finalized, logFilePath }
}
