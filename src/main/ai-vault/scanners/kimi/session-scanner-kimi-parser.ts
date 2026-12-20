import { createHash } from 'node:crypto'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import {
  openTranscriptReadStream,
  wslGatedReadFile
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { isMissingTranscriptPathError } from '../../discovery/session-path-absence'
import { createInterface } from 'node:readline'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  createAccumulator,
  finalizeSession,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionContent, addSessionText } from '../../parsing/session-scanner-messages'
import {
  kimiPrimaryAgentWirePath,
  kimiSessionIdFromStatePath,
  kimiSessionIndexPathFromStatePath,
  readKimiSessionIndex
} from './session-scanner-kimi-paths'
import type { FileWithMtime, SessionAccumulator } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import { asRecord } from '../../parsing/session-record-fields'
import {
  extractContentText,
  normalizeTitleText
} from '../../parsing/session-scanner-text-normalization'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../parsing/session-json-object'
import { numberValue } from '../../parsing/session-scanner-token-values'

// State supplies metadata, session_index supplies cwd, and the wire transcript supplies messages and usage.
export async function parseKimiSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  let stateRecord: Record<string, unknown> | null
  try {
    const text = await waitForAiVaultScan(
      wslGatedReadFile(file.path, 'utf-8', 'scan', signal),
      signal
    )
    // Never publish a different primary transcript under the revision observed at discovery.
    if (
      file.manifestDigest !== undefined &&
      createHash('sha256').update(text).digest('hex') !== file.manifestDigest
    ) {
      messages?.markIncomplete?.()
      return null
    }
    stateRecord = asRecord(JSON.parse(text))
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    // Propagate WSL refusal so an unreachable state file is not cached as no session.
    if (
      error instanceof WslTranscriptFsError ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      throw error
    }
    stateRecord = null
  }
  if (!stateRecord) {
    if (file.contentRevision !== undefined) {
      // A manifest observed during discovery became unreadable before this refresh.
      messages?.markIncomplete?.()
    }
    return null
  }

  const sessionId = kimiSessionIdFromStatePath(file.path)
  const accumulator = createAccumulator({ agent: 'kimi', file, sessionId, messages })

  // Kimi resume requires the indexed work directory; session IDs alone are not sufficient.
  const sessionIndex = await readKimiSessionIndex(
    kimiSessionIndexPathFromStatePath(file.path),
    signal
  )
  accumulator.cwd = sessionIndex.get(sessionId)?.workDir ?? null

  accumulator.title = normalizeTitleText(extractString(stateRecord.title) ?? '')
  accumulator.fallbackTitle = normalizeTitleText(extractString(stateRecord.lastPrompt) ?? '')
  // Older Kimi state stores ISO strings; v2 state stores epoch milliseconds.
  updateTimeline(accumulator, stateRecord.createdAt)
  updateTimeline(accumulator, stateRecord.updatedAt)

  await consumeKimiWireTranscript(
    accumulator,
    kimiPrimaryAgentWirePath(file.path, stateRecord),
    file.wireStamp,
    signal
  )

  return finalizeSession(accumulator, platform)
}

async function consumeKimiWireTranscript(
  accumulator: SessionAccumulator,
  wirePath: string,
  wireStamp: string | undefined,
  signal?: AbortSignal
): Promise<void> {
  let pendingAssistantText: string[] = []
  const flushAssistant = (): void => {
    const text = pendingAssistantText.join('')
    pendingAssistantText = []
    if (text) {
      accumulator.messageCount++
      addSessionText(accumulator, { role: 'assistant', text })
    }
  }

  const input = openTranscriptReadStream(
    wirePath,
    { encoding: 'utf-8', expectedStamp: wireStamp },
    'scan',
    signal
  )
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      await waitForAiVaultScan(accumulator.messages.drain?.() ?? Promise.resolve(), signal)
      const record = parseJsonObject(line)
      if (!record) {
        continue
      }
      switch (record.type) {
        case 'config.update':
          accumulator.model = extractString(record.modelAlias) ?? accumulator.model
          break
        case 'usage.record':
          accumulator.model = extractString(record.model) ?? accumulator.model
          accumulator.totalTokens += kimiUsageTotal(record.usage, record.usageScope)
          break
        case 'context.append_message':
          consumeKimiUserMessage(accumulator, record.message)
          break
        case 'context.append_loop_event':
          consumeKimiLoopEvent(record.event, pendingAssistantText, flushAssistant)
          break
        default:
          break
      }
    }
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    // Metadata-only sessions may list, but WSL refusal must propagate so missing wire content remains retryable.
    if (
      error instanceof WslTranscriptFsError ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      throw error
    }
    // A refused wire can still supply a metadata preview, but must not replace indexed turns.
    if (wireStamp !== undefined || !isMissingTranscriptPathError(error)) {
      accumulator.messages.markIncomplete?.()
    }
  } finally {
    // readline.close() leaves its input open; destroy the gated stream after read failures too.
    lines.close()
    input.destroy()
  }
  flushAssistant()
  await waitForAiVaultScan(accumulator.messages.drain?.() ?? Promise.resolve(), signal)
}

function consumeKimiUserMessage(accumulator: SessionAccumulator, value: unknown): void {
  const message = asRecord(value)
  // Kimi also labels injected reminders as user-role messages; origin.kind distinguishes real input.
  if (!message || message.role !== 'user' || asRecord(message.origin)?.kind !== 'user') {
    return
  }
  accumulator.messageCount++
  accumulator.title ??= extractContentText(message.content)
  addSessionContent(accumulator, 'user', message.content)
}

function consumeKimiLoopEvent(
  value: unknown,
  pendingAssistantText: string[],
  flushAssistant: () => void
): void {
  const event = asRecord(value)
  if (!event) {
    return
  }
  if (event.type === 'content.part') {
    const part = asRecord(event.part)
    // Normalize after joining chunks so per-chunk trimming cannot erase spacing.
    if (part?.type === 'text' && typeof part.text === 'string') {
      pendingAssistantText.push(part.text)
    }
    return
  }
  // Collapse streamed text chunks into one preview per assistant turn.
  if (event.type === 'step.end') {
    flushAssistant()
  }
}

// Sum turn usage buckets; ignore session-scoped totals to avoid double-counting cumulative usage.
function kimiUsageTotal(value: unknown, usageScope: unknown): number {
  if (usageScope === 'session') {
    return 0
  }
  const usage = asRecord(value)
  if (!usage) {
    return 0
  }
  return (
    numberValue(usage.inputOther) +
    numberValue(usage.output) +
    numberValue(usage.inputCacheRead) +
    numberValue(usage.inputCacheCreation)
  )
}
