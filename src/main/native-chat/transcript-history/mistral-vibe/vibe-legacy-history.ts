// COMPAT(vibe-session-logs): AI Vault needs the original log until Vibe imports the session on resume.
import { dirname } from 'node:path'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { FileWithMtime } from '../../../ai-vault/session-scanner-types'
import type { TranscriptMessageSink } from '../../../ai-vault/transcripts/session-transcript-consumers'
import {
  createAccumulator,
  finalizeSession,
  updateTimeline
} from '../../../ai-vault/parsing/session-scanner-accumulator'
import { addSessionText } from '../../../ai-vault/parsing/session-scanner-messages'
import { normalizeTitleText } from '../../../ai-vault/parsing/session-scanner-text-normalization'
import { vibeHistoryMessages } from './vibe-history-messages'
import { hasNewerVibeLegacyCopy, isVibeLegacySessionImported } from './vibe-legacy-duplicates'
import { createVibeLegacyMessageCounter, vibeLegacyEntries } from './vibe-legacy-entries'
import {
  isVibeLegacyMetaPath,
  readVibeLegacyMeta,
  readVibeLegacyRecords,
  type VibeLegacyMeta
} from './vibe-legacy-session'
import type { VibeObject } from './vibe-wire-values'

async function legacyMessages(
  directory: string,
  meta: VibeLegacyMeta,
  signal?: AbortSignal
): Promise<NativeChatMessage[]> {
  const records: VibeObject[] = []
  for await (const record of readVibeLegacyRecords(directory, signal)) {
    records.push(record)
  }
  // Vibe accepts an empty log only for a conversation that recorded no messages.
  if (!records.length && meta.totalMessages !== 0) {
    throw new SyntaxError('Vibe conversation has no saved messages')
  }
  return vibeHistoryMessages(vibeLegacyEntries(records, meta.startMs ?? 0))
}

export async function readVibeLegacyTranscript(
  path: string,
  sessionId: string,
  signal?: AbortSignal
): Promise<NativeChatMessage[]> {
  if (!isVibeLegacyMetaPath(path)) {
    throw new Error('Invalid Vibe transcript locator')
  }
  const meta = await readVibeLegacyMeta(dirname(path), signal)
  if (meta.sessionId !== sessionId) {
    throw new Error('Vibe transcript belongs to another session')
  }
  return legacyMessages(dirname(path), meta, signal)
}

/** Reads the whole log so a conversation Vibe could not load is reported instead of listed. */
async function previewAndCount(
  directory: string,
  meta: VibeLegacyMeta,
  signal?: AbortSignal
): Promise<{ preview: string | null; messageCount: number }> {
  let preview: string | null = null
  let records = 0
  const counter = createVibeLegacyMessageCounter()
  for await (const record of readVibeLegacyRecords(directory, signal)) {
    counter.add(record, records++)
    if (preview === null && record.role === 'user') {
      const [message] = vibeHistoryMessages(vibeLegacyEntries([record], 0))
      const block = message?.blocks.find((b) => b.type === 'text')
      preview = block?.type === 'text' ? block.text : null
    }
  }
  if (!records && meta.totalMessages !== 0) {
    throw new SyntaxError('Vibe conversation has no saved messages')
  }
  return { preview, messageCount: counter.count() }
}

/** Sessions saved before Vibe's unified store: a `meta.json` beside a `messages.jsonl` log. */
export async function scanVibeLegacyHistory(
  file: FileWithMtime,
  platform: NodeJS.Platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  signal?.throwIfAborted()
  const directory = dirname(file.path)
  const meta = await readVibeLegacyMeta(directory, signal)
  if (
    meta.parentSessionId ||
    (await hasNewerVibeLegacyCopy(directory, meta.sessionId, signal)) ||
    (await isVibeLegacySessionImported(directory, meta.sessionId, signal))
  ) {
    return null
  }
  const accumulator = createAccumulator({
    agent: 'mistral-vibe',
    file,
    sessionId: meta.sessionId,
    messages
  })
  accumulator.cwd = meta.cwd
  accumulator.model = meta.model
  accumulator.title = meta.title
  accumulator.totalTokens = meta.totalTokens
  for (const at of [meta.startMs, meta.endMs]) {
    if (at !== null) {
      updateTimeline(accumulator, new Date(at).toISOString())
    }
  }
  if (messages?.active) {
    for (const message of await legacyMessages(directory, meta, signal)) {
      signal?.throwIfAborted()
      const text = message.blocks
        .flatMap((block) =>
          block.type === 'text' ? [block.text] : block.type === 'tool-result' ? [block.output] : []
        )
        .join('\n\n')
      if (message.role === 'user' && text) {
        // Early Vibe versions saved no title.
        accumulator.title ??= normalizeTitleText(text)
      }
      if (message.role === 'user' || message.role === 'assistant' || message.role === 'tool') {
        addSessionText(accumulator, { role: message.role, text, timestamp: message.timestamp })
        accumulator.messageCount++
      }
      await messages.drain?.()
    }
  } else {
    // Counted as the full read counts: meta.total_messages also counts hidden injected records.
    const { preview, messageCount } = await previewAndCount(directory, meta, signal)
    accumulator.messageCount = messageCount
    if (preview) {
      accumulator.title ??= normalizeTitleText(preview)
      addSessionText(accumulator, { role: 'user', text: preview, timestamp: meta.startMs })
    }
  }
  return finalizeSession(accumulator, platform)
}
