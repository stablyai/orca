import { basename, dirname } from 'node:path'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultScanIssueText } from '../../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { extractString } from '../../../../shared/text/trimmed-string'
import { wslGatedReadFile } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { createAccumulator, finalizeSession } from '../../parsing/session-scanner-accumulator'
import { parseJsonObject } from '../../parsing/session-json-object'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import { arrayValue, asRecord } from '../../parsing/session-record-fields'
import { AiVaultScanIssueError } from '../../parsing/session-scan-issues'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { waitForAiVaultScan } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type { FileWithMtime } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import { applyVibeMetaFields, vibeMetaFields } from './session-scanner-vibe-meta'
import { openVibeUnifiedHistory } from './vibe-unified-session-store'

const PREVIEW = { previewScanLimit: 4096 }

/** Parses a chat from Vibe's unified store, found by its meta.json. */
export async function parseVibeUnifiedSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  const sessionDir = dirname(file.path)
  const meta = parseJsonObject(
    await waitForAiVaultScan(
      Promise.resolve().then(() => wslGatedReadFile(file.path, 'utf-8', 'scan', signal)),
      signal
    )
  )
  if (!meta) {
    throw new AiVaultScanIssueError(aiVaultScanIssueText('sessionMetadataUnreadable'))
  }
  const history = await openVibeUnifiedHistory(sessionDir, signal)
  const fields = vibeMetaFields(meta)
  const accumulator = createAccumulator({
    agent: 'mistral-vibe',
    file,
    sessionId: fields.sessionId ?? basename(sessionDir),
    messages
  })
  applyVibeMetaFields(accumulator, {
    ...fields,
    totalTokens: history.totalTokens ?? fields.totalTokens
  })
  for await (const entry of history.entries) {
    await waitForAiVaultScan(messages?.drain?.() ?? Promise.resolve(), signal)
    if (entry.type === 'message' && (entry.role === 'user' || entry.role === 'assistant')) {
      accumulator.messageCount += 1
      if (entry.role === 'user') {
        const text = arrayValue(entry.content)
          .flatMap((part) => extractString(asRecord(part)?.text) ?? [])
          .join('\n')
        if (text) {
          accumulator.title ??= normalizeTitleText(text)
          accumulator.lastUserPrompt = text
        }
      }
      addSessionContent(accumulator, entry.role, entry.content, entry.createdAt, PREVIEW)
    } else if (entry.type === 'effect') {
      const detail = asRecord(entry.detail)
      const name = extractString(detail?.toolName)
      if (name) {
        const call = { type: 'tool_use', id: entry.id, name, input: detail?.input ?? {} }
        addSessionContent(accumulator, 'assistant', [call], entry.createdAt, PREVIEW)
      }
      const output = extractString(asRecord(entry.state)?.outputText)
      if (output) {
        addSessionContent(accumulator, 'tool', output, entry.updatedAt, PREVIEW)
      }
    }
  }
  return finalizeSession(accumulator, platform)
}
