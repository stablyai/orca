import { waitForAiVaultScan } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { wslGatedReadFile } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { kiroV3TranscriptPathForManifest } from '../../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../parsing/session-json-object'
import { asRecord } from '../../parsing/session-record-fields'
import {
  createAccumulator,
  finalizeSession,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { consumeCompleteJsonlLines } from '../../parsing/session-scanner-jsonl-reader'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import {
  extractContentText,
  normalizeTitleText
} from '../../parsing/session-scanner-text-normalization'
import type { FileWithMtime, SessionAccumulator } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import type { SkippedTranscriptRecord } from '../../transcripts/session-transcript-record-budget'
import { listedKiroMetadata } from './session-scanner-kiro-parser'
import { kiroV3SessionDirName, kiroV3ManifestCwd } from './kiro-v3-layout'
export {
  isKiroV3SessionManifestPath,
  kiroV3SessionDirectoryPredicate,
  kiroV3ManifestCwd
} from './kiro-v3-layout'

function createKiroV3Accumulator(
  file: FileWithMtime,
  manifestContent: string,
  messages?: TranscriptMessageSink
): SessionAccumulator | null {
  const manifest = listedKiroMetadata(manifestContent)
  const sessionId = kiroV3SessionDirName(file.path)
  if (!manifest || !sessionId) {
    return null
  }
  const accumulator = createAccumulator({
    agent: 'kiro',
    file,
    // Use the validated `sess_<uuid>` directory name rather than untrusted manifest `id`.
    sessionId,
    messages
  })
  accumulator.cwd = kiroV3ManifestCwd(manifest) ?? extractString(manifest.cwd)
  accumulator.title = normalizeTitleText(extractString(manifest.title) ?? '') || null
  accumulator.model = extractString(manifest.modelId) ?? extractString(manifest.model)
  updateTimeline(accumulator, manifest.createdAt)
  updateTimeline(accumulator, manifest.lastModifiedAt)
  updateTimeline(accumulator, manifest.updatedAt)
  return accumulator
}

function consumeKiroV3TranscriptLine(accumulator: SessionAccumulator, line: string): void {
  const record = parseJsonObject(line)
  const payload = asRecord(record?.payload)
  if (!record || !payload) {
    return
  }
  updateTimeline(accumulator, record.timestamp)
  if (payload.type === 'user') {
    accumulator.messageCount++
    if (!accumulator.title && !accumulator.fallbackTitle) {
      accumulator.fallbackTitle = extractContentText(payload.content)
    }
    addSessionContent(accumulator, 'user', payload.content, record.timestamp)
    return
  }
  // Skip Reasoning and Summary assistant entries; only `Say` is a user-visible reply.
  if (payload.type === 'assistant' && payload.operationType === 'Say') {
    accumulator.messageCount++
    addSessionContent(accumulator, 'assistant', payload.content, record.timestamp)
  }
}

export async function parseKiroV3SessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  onSkippedRecords?: (records: SkippedTranscriptRecord[]) => void,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  let manifestContent: string
  try {
    manifestContent = await waitForAiVaultScan(
      wslGatedReadFile(file.path, 'utf-8', 'scan', signal),
      signal
    )
  } catch (error) {
    // Only definitive absence means no session; transient/WSL errors propagate so the cache retries.
    if (!(error instanceof WslTranscriptFsError) && isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
  const accumulator = createKiroV3Accumulator(file, manifestContent, messages)
  if (!accumulator) {
    return null
  }
  try {
    const { trailingPartialLine, skippedRecords } = await consumeCompleteJsonlLines({
      path: kiroV3TranscriptPathForManifest(file.path),
      start: 0,
      signal,
      drain: () => messages?.drain?.() ?? Promise.resolve(),
      onLine: (line) => consumeKiroV3TranscriptLine(accumulator, line)
    })
    onSkippedRecords?.(skippedRecords)
    if (trailingPartialLine) {
      consumeKiroV3TranscriptLine(accumulator, trailingPartialLine)
    }
  } catch (error) {
    // A missing transcript is a valid empty session; other read failures propagate.
    if (error instanceof WslTranscriptFsError || !isDefinitiveAbsence(error)) {
      throw error
    }
  }
  return finalizeSession(accumulator, platform)
}
