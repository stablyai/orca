import { readFile, stat } from 'node:fs/promises'
import { sessionIdFromFileName } from '../../../ai-vault/parsing/session-scanner-accumulator'
import { arrayValue, asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { timestampMs } from '../../../ai-vault/parsing/session-record-time'
import { extractContentText } from '../../../ai-vault/parsing/session-scanner-text-normalization'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatRole
} from '../../../../shared/native-chat/native-chat-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { extractString } from '../../../../shared/text/trimmed-string'
import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import {
  assertAdoptedSourceIdentity,
  type AdoptedTranscriptSource
} from './adopted-transcript-source'
import { createNewestItemWindow } from './journal-newest-item-window'
import { replacementItem } from './journal-replacement-items'
import type { RecordIdImportResult } from './journal-record-id-import'
import { JCODE_IMPORT_TOO_LARGE, mergeJcodeJournalMessages } from './journal-jcode-replay'

/** Internal display roles and scheduled runs must not seed chat history. */
function isInjectedContextMessage(message: Record<string, unknown>): boolean {
  if (message.display_role === 'system' || message.display_role === 'background_task') {
    return true
  }
  if (message.role === 'system') {
    return true
  }
  const content = message.content
  if (typeof content === 'string') {
    return isInjectedPrefix(content)
  }
  return arrayValue(content).some((raw) => {
    const block = asRecord(raw)
    return block?.type === 'text' && isInjectedPrefix(extractString(block.text))
  })
}

/** Only text blocks are checked; a tool result can be megabytes and never a reminder. */
function isInjectedPrefix(text: string | null): boolean {
  return Boolean(text?.startsWith('[Scheduled task]') || text?.startsWith('<system-reminder>'))
}

type ImportedBlock = {
  role: NativeChatRole
  block: NativeChatBlock
  /** Appended to the message id, so split blocks keep stable, distinct record ids. */
  suffix: string
}

function hasImagePart(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(hasImagePart)
  }
  const record = asRecord(value)
  if (!record) {
    return false
  }
  return record.type === 'image' || Object.values(record).some(hasImagePart)
}

function toolResultOutput(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  const text = extractContentText(value)
  if (text !== null) {
    return text
  }
  // An image-only result has no text, so the JSON fallback would copy its base64 payload whole.
  if (hasImagePart(value)) {
    return '[image omitted]'
  }
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** Jcode keeps arguments as an object, but older snapshots may carry a JSON string. */
function toolInput(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value ?? {}
  }
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function contentBlocks(
  content: unknown,
  messageRole: 'user' | 'assistant' | 'tool'
): ImportedBlock[] {
  const blocks =
    typeof content === 'string' ? [{ type: 'text', text: content }] : arrayValue(content)
  const imported: ImportedBlock[] = []
  for (const [index, raw] of blocks.entries()) {
    const block = asRecord(raw)
    if (!block) {
      continue
    }
    const suffix = `:${index}`
    const type = extractString(block.type)
    if (type === 'text') {
      const text = extractString(block.text)
      if (text) {
        imported.push({ role: messageRole, block: { type: 'text', text }, suffix })
      }
    } else if (type === 'reasoning') {
      const text = extractString(block.text)
      if (text) {
        imported.push({ role: 'reasoning', block: { type: 'text', text }, suffix })
      }
    } else if (type === 'tool_use') {
      const callId = extractString(block.id)
      imported.push({
        role: 'assistant',
        block: {
          type: 'tool-call',
          name: extractString(block.name) ?? 'tool',
          input: toolInput(block.input),
          ...(callId ? { callId } : {})
        },
        suffix
      })
    } else if (type === 'tool_result') {
      const callId = extractString(block.tool_use_id)
      imported.push({
        role: 'tool',
        block: {
          type: 'tool-result',
          output: toolResultOutput(block.content),
          ...(block.is_error === true || block.isError === true ? { isError: true } : {}),
          ...(callId ? { callId } : {})
        },
        suffix
      })
    }
    // Images stay out of the journal: Jcode stores base64, which would exceed its row budget.
    // tool_reference is display metadata for the following tool call.
  }
  return imported
}

export async function prepareJcodeImport(
  sessionId: string,
  options: { filePath?: string; source?: AdoptedTranscriptSource; signal?: AbortSignal },
  limits: JournalPayloadLimits,
  retainedBytes: number
): Promise<RecordIdImportResult> {
  const { filePath, source, signal } = options
  if (!filePath) {
    return { ok: false, error: `No transcript found for jcode session ${sessionId}` }
  }
  try {
    const info = await stat(filePath)
    if (!info.isFile()) {
      return { ok: false, error: `No transcript found for jcode session ${sessionId}` }
    }
    // A snapshot is read whole, so cap it at the retained-history budget rather than risk the
    // main process. Larger sessions still open in a terminal and can be forked there.
    if (info.size > retainedBytes) {
      return { ok: false, error: JCODE_IMPORT_TOO_LARGE }
    }
    const record = asRecord(JSON.parse(await readFile(filePath, 'utf8')))
    if (!record) {
      return { ok: false, error: 'The saved conversation could not be read.' }
    }
    const storedId =
      extractString(record.id) ??
      extractString(record.session_id) ??
      sessionIdFromFileName(filePath)
    if (storedId !== sessionId) {
      return {
        ok: false,
        error: 'The saved conversation does not match the requested provider identity.'
      }
    }
    signal?.throwIfAborted()
    if (source) {
      const cwd = extractString(record.working_dir) ?? extractString(record.working_directory)
      await assertAdoptedSourceIdentity(source, { sessionId: storedId, cwd }, Boolean(cwd), signal)
    }

    const messageContainer = record.messages
    if (messageContainer !== undefined && !Array.isArray(messageContainer)) {
      return { ok: false, error: 'The saved conversation has invalid message history.' }
    }
    const merged = await mergeJcodeJournalMessages(
      filePath,
      arrayValue(messageContainer),
      retainedBytes,
      signal
    )
    if (!merged.ok) {
      return merged
    }
    const newest = createNewestItemWindow(retainedBytes)
    let imported = 0
    let latestReplyId: string | undefined
    const rawMessages = merged.messages
    for (const [messageIndex, rawMessage] of rawMessages.entries()) {
      signal?.throwIfAborted()
      const message = asRecord(rawMessage)
      if (!message || isInjectedContextMessage(message)) {
        continue
      }
      const role = extractString(message.role)
      if (role !== 'user' && role !== 'assistant' && role !== 'tool') {
        continue
      }
      const timestamp = timestampMs(message.timestamp)
      const messageId = extractString(message.id) ?? `message-${messageIndex}`
      for (const part of contentBlocks(message.content, role)) {
        const chat: NativeChatMessage = {
          id: `${messageId}${part.suffix}`,
          role: part.role,
          blocks: [part.block],
          timestamp: Number.isFinite(timestamp) ? timestamp : null,
          source: 'transcript'
        }
        newest.push(
          replacementItem(
            chat,
            {
              provider: 'legacy',
              agent: 'jcode',
              sessionId,
              recordId: chat.id
            },
            limits
          )
        )
        if (part.role === 'assistant' && part.block.type === 'text') {
          latestReplyId = chat.id
        }
        imported++
      }
    }
    if (newest.dropped() > 0) {
      return { ok: false, error: JCODE_IMPORT_TOO_LARGE }
    }
    // ACP session/fork always copies the whole saved snapshot, so only its newest reply is a
    // provable tip. Older replies would need provider-native turn boundaries Jcode does not keep.
    return {
      ok: true,
      items: newest.items(),
      sourceEmpty: imported === 0,
      ...(latestReplyId
        ? {
            forkTipItemIds: [
              agentJournalItemKey({
                provider: 'legacy',
                agent: 'jcode',
                sessionId,
                recordId: latestReplyId
              })
            ]
          }
        : {})
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      cause: error
    }
  }
}
