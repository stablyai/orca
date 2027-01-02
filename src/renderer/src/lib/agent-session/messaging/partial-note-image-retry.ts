import type { AgentSessionAttachmentPathUploadResult } from '#shared/agent-session/agent-session-attachments'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  formatSameHostOverflowNotePrompt,
  resolveCrossHostNoteImageUpload
} from './cross-workspace-notes-context'

export type PartialNoteImageRetryKey = {
  targetHostId: ExecutionHostId
  sessionId: string
  worktreeId: string
  /** The notes without generated workspace context, which changes between retries. */
  noteContent: string
  imagePaths: readonly string[]
}

export type PartialNoteImageRetryRecord = {
  deliveredImagePaths: readonly string[]
  missingImagePaths: readonly string[]
  noteReference: string
}

const MAX_PARTIAL_RETRY_RECORDS = 64
const MAX_NOTE_REFERENCE_LENGTH = 120

const partialRetries = new Map<string, PartialNoteImageRetryRecord>()

function buildRetryKey(key: PartialNoteImageRetryKey): string {
  return JSON.stringify([
    key.targetHostId,
    key.sessionId,
    key.worktreeId,
    key.noteContent,
    key.imagePaths
  ])
}

function sanitizeReferenceLine(value: string): string {
  const cleaned = value
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= MAX_NOTE_REFERENCE_LENGTH) {
    return cleaned
  }
  return `${cleaned.slice(0, MAX_NOTE_REFERENCE_LENGTH - 1).trimEnd()}…`
}

/** Extracts a concise single-line label identifying an already-sent review note batch without repeating its body. */
export function summarizeDeliveredNoteReference(prompt: string): string {
  const trimmed = prompt.trim()
  if (!trimmed) {
    return ''
  }
  let workspaceLabel = ''
  let body = trimmed
  if (trimmed.startsWith('[Source workspace context]\n')) {
    const splitAt = trimmed.indexOf('\n\n')
    const header = splitAt === -1 ? trimmed : trimmed.slice(0, splitAt)
    body = splitAt === -1 ? '' : trimmed.slice(splitAt + 2).trim()
    const workspaceLine = header.split('\n').find((line) => line.startsWith('Workspace: '))
    if (workspaceLine) {
      const raw = workspaceLine.slice('Workspace: '.length)
      const idIndex = raw.indexOf(' (id: ')
      workspaceLabel = sanitizeReferenceLine(idIndex === -1 ? raw : raw.slice(0, idIndex))
    }
  }
  const firstBodyLine = body
    .split('\n')
    .map((line) => sanitizeReferenceLine(line))
    .find(Boolean)

  if (firstBodyLine && workspaceLabel) {
    return `${firstBodyLine} (${workspaceLabel})`
  }
  return firstBodyLine || workspaceLabel
}

/** Formats a short follow-up message carrying only the newly uploaded retry screenshots. */
export function formatMissingScreenshotsRetryPrompt(
  noteReference: string,
  uploadResult: AgentSessionAttachmentPathUploadResult,
  overflowPaths: readonly string[] = []
): { prompt: string; attachmentPaths: string[] } {
  const lead = noteReference
    ? `Follow-up screenshots for the previously sent notes (${noteReference}):`
    : 'Follow-up screenshots for the previously sent notes:'
  const lines = [
    lead,
    ...uploadResult.uploaded.map((entry) => `- ${entry.path} (replaces ${entry.sourcePath})`)
  ]
  const remaining = resolveCrossHostNoteImageUpload(
    '',
    {
      uploaded: [],
      skipped: uploadResult.skipped,
      failed: uploadResult.failed
    },
    overflowPaths
  ).prompt.trim()
  const stillMissingNote = remaining
    ? remaining.replace(
        'Note: Screenshots could not be attached',
        'Note: Some screenshots could not be attached'
      )
    : ''
  return {
    prompt: stillMissingNote ? `${lines.join('\n')}\n\n${stillMissingNote}` : lines.join('\n'),
    attachmentPaths: uploadResult.uploaded.map((entry) => entry.path)
  }
}

/** Formats a short follow-up message carrying only the next batch of same-host screenshots. */
export function formatSameHostScreenshotsRetryPrompt(
  noteReference: string,
  attachedPaths: readonly string[],
  overflowPaths: readonly string[] = []
): { prompt: string; attachmentPaths: string[] } {
  const lead = noteReference
    ? `Follow-up screenshots for the previously sent notes (${noteReference}):`
    : 'Follow-up screenshots for the previously sent notes:'
  const body = [lead, ...attachedPaths.map((path) => `- ${path}`)].join('\n')
  return {
    prompt: formatSameHostOverflowNotePrompt(body, overflowPaths),
    attachmentPaths: [...attachedPaths]
  }
}

export function getPartialNoteImageRetry(
  key: PartialNoteImageRetryKey
): PartialNoteImageRetryRecord | null {
  return partialRetries.get(buildRetryKey(key)) ?? null
}

/** Records delivered vs still-missing screenshot paths for a recorded send, or clears the entry once all images landed. */
export function recordPartialNoteImageDelivery(
  key: PartialNoteImageRetryKey,
  outcome: {
    sentPrompt: string
    uploadedSourcePaths: readonly string[]
    missingSourcePaths: readonly string[]
  }
): void {
  const mapKey = buildRetryKey(key)
  if (outcome.missingSourcePaths.length === 0) {
    partialRetries.delete(mapKey)
    return
  }
  const previous = partialRetries.get(mapKey)
  const delivered = new Set<string>(previous?.deliveredImagePaths ?? [])
  for (const path of outcome.uploadedSourcePaths) {
    delivered.add(path)
  }
  partialRetries.delete(mapKey)
  partialRetries.set(mapKey, {
    deliveredImagePaths: [...delivered],
    missingImagePaths: [...outcome.missingSourcePaths],
    noteReference: previous?.noteReference ?? summarizeDeliveredNoteReference(outcome.sentPrompt)
  })
  while (partialRetries.size > MAX_PARTIAL_RETRY_RECORDS) {
    const oldest = partialRetries.keys().next().value
    if (oldest === undefined) {
      break
    }
    partialRetries.delete(oldest)
  }
}

export function resetPartialNoteImageRetriesForTests(): void {
  partialRetries.clear()
}
