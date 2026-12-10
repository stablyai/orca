import type {
  AiVaultSession,
  AiVaultSessionPreviewMessage
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FileWithMtime } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  createAccumulator,
  finalizeSession,
  sessionIdFromFileName,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import { asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import {
  extractContentText,
  normalizeTitleText
} from '../../parsing/session-scanner-text-normalization'
import { numberValue } from '../../parsing/session-scanner-token-values'
import { wslGatedReadFile } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { waitForAiVaultScan } from '../../scan-lifecycle/ai-vault-scan-cancellation'

type ParserSessionOptions = {
  executionHostId?: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
  messages?: TranscriptMessageSink
}

const ROLE_BY_MESSAGE_ROLE: Record<string, AiVaultSessionPreviewMessage['role']> = {
  user: 'user',
  assistant: 'assistant',
  toolResult: 'tool'
}

// run_start/run_end and the mode record describe a run, not the conversation.
function isConversationRecord(record: Record<string, unknown>): boolean {
  return record.role === 'user' || record.role === 'assistant' || record.role === 'toolResult'
}

function zenMessageTokens(record: Record<string, unknown>): number {
  const usage = asRecord(record.usage)
  return usage ? numberValue(usage.input) + numberValue(usage.output) : 0
}

export async function parseZenSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  const text = await waitForAiVaultScan(
    wslGatedReadFile(file.path, 'utf-8', 'scan', signal),
    signal
  )
  return parseZenSessionContent(file, text, platform, { messages })
}

export function parseZenSessionContent(
  file: FileWithMtime,
  content: string,
  platform: NodeJS.Platform = process.platform,
  options: ParserSessionOptions = {}
): AiVaultSession | null {
  const accumulator = createAccumulator({
    agent: 'zen',
    file,
    sessionId: sessionIdFromFileName(file.path),
    messages: options.messages
  })
  for (const line of content.split('\n')) {
    if (!line.trim()) {
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      // A torn tail line is normal for a session still being written.
      continue
    }
    const record = asRecord(parsed)
    if (!record) {
      continue
    }
    if (record.type === 'session') {
      accumulator.sessionId = extractString(record.id) ?? accumulator.sessionId
      accumulator.cwd = extractString(record.cwd)
      updateTimeline(accumulator, record.createdAt)
      continue
    }
    if (!isConversationRecord(record)) {
      continue
    }
    updateTimeline(accumulator, record.timestamp)
    const role = ROLE_BY_MESSAGE_ROLE[extractString(record.role) ?? ''] ?? 'unknown'
    if (role === 'user') {
      const title = normalizeTitleText(extractContentText(record.content) ?? '')
      accumulator.title ??= title || null
    }
    if (role === 'assistant') {
      accumulator.model = extractString(record.model) ?? accumulator.model
    }
    accumulator.messageCount++
    accumulator.totalTokens += zenMessageTokens(record)
    addSessionContent(accumulator, role, record.content, record.timestamp)
  }
  return finalizeSession(accumulator, platform, options)
}
