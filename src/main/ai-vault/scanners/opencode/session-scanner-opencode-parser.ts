import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import {
  wslGatedReaddir,
  wslGatedReadFile
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { basename, dirname, join } from 'node:path'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { FileWithMtime, SessionAccumulator } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  createAccumulator,
  finalizeSession,
  sessionIdFromFileName,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { isOrcaDispatchPrompt } from '#shared/agent-status/presentation/agent-row-primary-text'
import {
  addSessionContent,
  addPreviewMessage,
  applyOrcaWorkerOpening,
  SESSION_PREVIEW_MESSAGE_LIMIT
} from '../../parsing/session-scanner-messages'
import { decodeSessionMessage } from '../../transcripts/session-decoded-message'
import { shouldCaptureFullFirstUserPrompt } from '../../prompts/session-scanner-first-user-prompt'
import { asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import { timeObjectValue, timestampMs } from '../../parsing/session-record-time'
import {
  extractContentText,
  extractPreviewContentText,
  normalizeTitleText
} from '../../parsing/session-scanner-text-normalization'
import { tokenTotal } from '../../parsing/session-scanner-token-values'
import { openCodeToolInput, openCodeToolOutcome } from './session-scanner-opencode-tool-state'

/** Scope discovery reads cwd without opening message files. */
export function openCodeSessionCwd(record: Record<string, unknown>): string | null {
  return extractString(record.directory)
}

export async function parseOpenCodeSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  const parsed: unknown = JSON.parse(
    await waitForAiVaultScan(wslGatedReadFile(file.path, 'utf-8', 'scan', signal), signal)
  )
  const record = asRecord(parsed)
  if (!record) {
    return null
  }
  const sessionId = extractString(record.id) ?? sessionIdFromFileName(file.path)
  const accumulator = createAccumulator({ agent: 'opencode', file, sessionId, messages })
  accumulator.title = normalizeTitleText(extractString(record.title) ?? '')
  accumulator.cwd = openCodeSessionCwd(record)
  updateTimeline(accumulator, timeObjectValue(record.time, 'created'))
  updateTimeline(accumulator, timeObjectValue(record.time, 'updated'))
  await consumeOpenCodeMessages(accumulator, findOpenCodeStorageRoot(file.path), sessionId, signal)
  return finalizeSession(accumulator, platform)
}

type OpenCodeJsonFile = { name: string; record: Record<string, unknown> }
type OpenCodeMessageFile = OpenCodeJsonFile & {
  createdMs: number
  inline?: { preview: string | null; hasText: boolean; dispatchOpening?: string }
}

const OPENCODE_JSON_PREVIEW_MESSAGE_WINDOW = 100
// Enough of an inline opening prompt to match a dispatch preamble and its first task line.
const OPENCODE_DISPATCH_OPENING_LIMIT = 34_000

async function readOpenCodeJsonFile(
  path: string,
  signal?: AbortSignal
): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(
      await waitForAiVaultScan(wslGatedReadFile(path, 'utf-8', 'scan', signal), signal)
    )
    return asRecord(parsed)
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    // Skip malformed live writes, but keep an unreachable WSL transcript retryable.
    if (error instanceof WslTranscriptFsError) {
      throw error
    }
    return null
  }
}

async function readOpenCodeJsonDirectory<T>(
  directory: string,
  project: (file: OpenCodeJsonFile) => T,
  signal?: AbortSignal
): Promise<T[]> {
  let entries
  try {
    entries = await waitForAiVaultScan(wslGatedReaddir(directory, 'scan', signal), signal)
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    // Propagate WSL refusal so an unreachable directory is not cached as an empty transcript.
    if (error instanceof WslTranscriptFsError) {
      throw error
    }
    return []
  }
  const records: T[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      continue
    }
    const record = await readOpenCodeJsonFile(join(directory, entry.name), signal)
    if (record) {
      records.push(project({ name: entry.name, record }))
    }
  }
  return records
}

/** Retain metadata and a bounded inline preview, never every legacy message body at once. */
function openCodeMessageMetadata(
  { name, record }: OpenCodeJsonFile,
  decodePreview: boolean
): OpenCodeMessageFile {
  const createdMs = timestampMs(timeObjectValue(record.time, 'created'))
  const role = extractString(record.role)
  const summary = role === 'user' ? asRecord(record.summary) : null
  const inline = record.content !== undefined && record.content !== null
  const blocks =
    decodePreview && inline && (role === 'user' || role === 'assistant')
      ? decodeSessionMessage(role, record.content, null, { includeTools: false }).blocks
      : []
  const text = blocks.flatMap((block) => (block.kind === 'text' ? [block.text] : []))
  const opening =
    role === 'user' && text.length > 0 ? (text.find(isOrcaDispatchPrompt) ?? text[0] ?? '') : ''
  const dispatchOpening =
    opening && isOrcaDispatchPrompt(opening)
      ? opening.slice(0, OPENCODE_DISPATCH_OPENING_LIMIT)
      : undefined
  return {
    name,
    record: {
      role: record.role,
      time: record.time,
      // User summaries can also hold large file diffs.
      summary: summary && { title: summary.title, body: summary.body },
      model: record.model,
      modelID: record.modelID,
      tokens: record.tokens
    },
    createdMs: Number.isFinite(createdMs) ? createdMs : Number.POSITIVE_INFINITY,
    ...(inline && {
      inline: {
        preview: extractPreviewContentText(text, role ?? undefined),
        hasText: text.length > 0,
        ...(dispatchOpening ? { dispatchOpening } : {})
      }
    })
  }
}

// Rebuild arbitrary directory order by creation time; undated files sort last so they cannot displace the first prompt.
async function readOpenCodeMessagesInOrder(
  messageDir: string,
  decodePreview: boolean,
  signal?: AbortSignal
): Promise<OpenCodeMessageFile[]> {
  const messages = await readOpenCodeJsonDirectory(
    messageDir,
    (file) => openCodeMessageMetadata(file, decodePreview),
    signal
  )
  return messages.sort((a, b) => a.createdMs - b.createdMs || a.name.localeCompare(b.name))
}

// MessageV2.parts lists part/<message file key>/ and sorts by part ID, which names each file.
async function readOpenCodeMessageParts(
  storageRoot: string,
  messageFileName: string,
  signal?: AbortSignal
): Promise<Record<string, unknown>[]> {
  const parts = await readOpenCodeJsonDirectory(
    join(storageRoot, 'part', basename(messageFileName, '.json')),
    (file) => file,
    signal
  )
  parts.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return parts.flatMap(({ record }) => {
    if (record.type !== 'tool') {
      // OpenCode adds synthetic text, such as a mentioned file's contents, for the model only.
      return record.synthetic === true ? [] : [record]
    }
    const state = asRecord(record.state)
    return [
      { type: 'tool_use', name: record.tool, input: openCodeToolInput(state?.input) },
      { type: 'tool_result', content: openCodeToolOutcome(state) }
    ]
  })
}

// Listing keeps only the newest previews, so read the newest messages' parts until
// one more preview than is kept turns up; the window bounds tool-only tails like the SQLite preview query.
async function readOpenCodePreviewTail(
  storageRoot: string,
  messages: readonly OpenCodeMessageFile[],
  signal?: AbortSignal
): Promise<Map<number, unknown>> {
  const tail = new Map<number, unknown>()
  let previews = 0
  for (
    let index = messages.length - 1;
    index >= 0 &&
    previews <= SESSION_PREVIEW_MESSAGE_LIMIT &&
    tail.size < OPENCODE_JSON_PREVIEW_MESSAGE_WINDOW;
    index--
  ) {
    const { name, record, inline } = messages[index]
    const role = extractString(record.role)
    if (role !== 'user' && role !== 'assistant') {
      continue
    }
    if (inline) {
      // It still occupies a slot in the preview window, but its body need not stay in memory.
      tail.set(index, undefined)
      if (inline.hasText) {
        previews++
      }
      continue
    }
    const content = await readOpenCodeMessageParts(storageRoot, name, signal)
    tail.set(index, content)
    const { blocks } = decodeSessionMessage(role, content, null, { includeTools: false })
    if (blocks.some((block) => block.kind === 'text')) {
      previews++
    }
  }
  return tail
}

async function classifyOpenCodeOpeningMessage(
  accumulator: SessionAccumulator,
  storageRoot: string,
  name: string,
  inline: OpenCodeMessageFile['inline'],
  signal?: AbortSignal
): Promise<void> {
  if (accumulator.sessionOrigin) {
    return
  }
  if (inline) {
    if (!inline.hasText) {
      return
    }
    if (inline.dispatchOpening) {
      applyOrcaWorkerOpening(accumulator, inline.dispatchOpening)
    } else {
      accumulator.sessionOrigin = 'main'
    }
    return
  }
  const openingParts = await readOpenCodeMessageParts(storageRoot, name, signal)
  const openingBlocks = decodeSessionMessage('user', openingParts, null, {
    includeTools: false
  }).blocks
  const openingPartsText = openingBlocks.flatMap((block) =>
    block.kind === 'text' ? [block.text] : []
  )
  const openingText = openingPartsText.find(isOrcaDispatchPrompt) ?? openingPartsText[0] ?? ''
  if (openingText.trim()) {
    applyOrcaWorkerOpening(accumulator, openingText, {
      rawTitle: extractContentText(openingPartsText) ?? normalizeTitleText(openingText)
    })
  }
}

function shouldReadOpeningOnly(args: {
  listing: boolean
  fullFirstUserPrompt: boolean
  inline: OpenCodeMessageFile['inline']
  role: string
  hasOrigin: boolean
  inPreviewTail: boolean
}): boolean {
  return (
    args.listing &&
    !args.fullFirstUserPrompt &&
    !args.inline &&
    args.role === 'user' &&
    !args.hasOrigin &&
    !args.inPreviewTail
  )
}

export async function consumeOpenCodeMessages(
  accumulator: SessionAccumulator,
  storageRoot: string | null,
  sessionId: string,
  signal?: AbortSignal
): Promise<void> {
  if (!storageRoot) {
    return
  }
  const messageDir = join(storageRoot, 'message', sessionId)
  const listing = !accumulator.messages.active
  // Indexing decodes each full body on the second read, so a preview here would be wasted.
  const messages = await readOpenCodeMessagesInOrder(messageDir, listing, signal)
  // The on-demand first-prompt read keeps only firstUserPrompt, so it skips the preview tail.
  const fullFirstUserPrompt = shouldCaptureFullFirstUserPrompt()
  const previewTail =
    listing && !fullFirstUserPrompt
      ? await readOpenCodePreviewTail(storageRoot, messages, signal)
      : null
  for (const [index, { name, record: message, inline }] of messages.entries()) {
    await waitForAiVaultScan(accumulator.messages.drain?.() ?? Promise.resolve(), signal)
    const role = extractString(message.role)
    if (role === 'user' || role === 'assistant') {
      accumulator.messageCount++
      updateTimeline(accumulator, timeObjectValue(message.time, 'created'))
      const summary = asRecord(message.summary)
      if (role === 'user') {
        accumulator.title ??= extractString(summary?.title) ?? extractString(summary?.body)
      }
      const timestamp = timeObjectValue(message.time, 'created')
      const readsOpeningOnly = shouldReadOpeningOnly({
        listing,
        fullFirstUserPrompt,
        inline,
        role,
        hasOrigin: Boolean(accumulator.sessionOrigin),
        inPreviewTail: previewTail?.has(index) === true
      })
      const readsParts =
        !listing || (fullFirstUserPrompt && role === 'user' && !accumulator.firstUserPrompt)
      let hasPreview: boolean
      if (inline && !readsParts) {
        if (role === 'user') {
          await classifyOpenCodeOpeningMessage(accumulator, storageRoot, name, inline, signal)
        }
        // Legacy inline previews include older messages beyond the separately stored parts window.
        hasPreview = addPreviewMessage(accumulator, { role, text: inline.preview, timestamp })
      } else if (readsOpeningOnly) {
        await classifyOpenCodeOpeningMessage(accumulator, storageRoot, name, undefined, signal)
        hasPreview = false
      } else {
        const body = inline ? await readOpenCodeJsonFile(join(messageDir, name), signal) : null
        const inlineContent = body?.content ?? undefined
        if (inline && inlineContent === undefined) {
          // A message changed after metadata was read; consumers must not commit a partial index.
          accumulator.messages.markIncomplete?.()
        }
        const content =
          inlineContent ??
          previewTail?.get(index) ??
          (readsParts ? await readOpenCodeMessageParts(storageRoot, name, signal) : undefined)
        hasPreview = addSessionContent(accumulator, role, content, timestamp)
      }
      if (!hasPreview) {
        addPreviewMessage(accumulator, {
          role,
          text: extractString(summary?.body) ?? extractString(summary?.title),
          timestamp
        })
      }
      accumulator.model =
        extractString(asRecord(message.model)?.modelID) ||
        extractString(message.modelID) ||
        accumulator.model
      accumulator.totalTokens += tokenTotal(message.tokens)
    }
  }
}

function findOpenCodeStorageRoot(filePath: string): string | null {
  const sessionDir = dirname(filePath)
  const sessionRoot = dirname(sessionDir)
  if (basename(sessionRoot) !== 'session') {
    return null
  }
  return dirname(sessionRoot)
}
