import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import { isNativeChatPickedSkillDraft } from '../../../../../../src/shared/native-chat/input/commands/native-chat-side-chat-command'
import { isSlashCommandDraft } from '../../../../../../src/shared/native-chat/input/commands/native-chat-slash-commands'
import { formatNativeChatQuote } from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'
import { stripHiddenPromptCharacters } from '../../../../../../src/shared/text/prompt-hidden-characters'

export type MobileNativeChatDraftAnnotation = {
  readonly id: string
  readonly quote: string
  readonly comment: string
  readonly replyId?: string
  readonly createdAt: number
  readonly updatedAt: number
}

export type MobileNativeChatAnnotationSelection = {
  readonly quote: string
  readonly replyId?: string
}

function sanitizeAnnotationText(raw: string): string {
  return stripHiddenPromptCharacters(raw).text.trim()
}

/** Formats saved passage annotations to match desktop PR #33241 byte-for-byte. */
export function formatNativeChatAnnotations(
  notes: readonly Pick<MobileNativeChatDraftAnnotation, 'quote' | 'comment'>[]
): string {
  return notes
    .flatMap((note) => {
      const quote = sanitizeAnnotationText(note.quote)
      const comment = sanitizeAnnotationText(note.comment)
      return quote && comment ? [`${formatNativeChatQuote(quote)}${comment}`] : []
    })
    .join('\n\n')
}

/** Composes optional composer prose ahead of formatted passage annotations into one message. */
export function composeAnnotatedMessageText(
  composerText: string,
  notes: readonly Pick<MobileNativeChatDraftAnnotation, 'quote' | 'comment'>[]
): string {
  const annotations = formatNativeChatAnnotations(notes)
  if (!annotations) {
    return composerText
  }
  return [composerText.trim(), annotations].filter(Boolean).join('\n\n')
}

export function createMobileNativeChatAnnotation(input: {
  quote: string
  comment: string
  replyId?: string | null
  now?: number
}): MobileNativeChatDraftAnnotation | null {
  const quote = sanitizeAnnotationText(input.quote)
  const comment = sanitizeAnnotationText(input.comment)
  if (!quote || !comment) {
    return null
  }
  const timestamp = input.now ?? Date.now()
  const replyId = typeof input.replyId === 'string' ? input.replyId.trim() : ''
  return {
    id: createUuidV4(),
    quote,
    comment,
    ...(replyId ? { replyId } : {}),
    createdAt: timestamp,
    updatedAt: timestamp
  }
}

export function updateMobileNativeChatAnnotation(
  notes: readonly MobileNativeChatDraftAnnotation[],
  id: string,
  comment: string,
  now = Date.now()
): readonly MobileNativeChatDraftAnnotation[] {
  const trimmed = sanitizeAnnotationText(comment)
  if (!trimmed) {
    return notes
  }
  let changed = false
  const next = notes.map((note) => {
    if (note.id !== id) {
      return note
    }
    changed = true
    return {
      ...note,
      comment: trimmed,
      // Guarantee a strictly newer revision even when edited within the same millisecond.
      updatedAt: Math.max(now, note.updatedAt + 1)
    }
  })
  return changed ? next : notes
}

export function removeMobileNativeChatAnnotation(
  notes: readonly MobileNativeChatDraftAnnotation[],
  id: string
): readonly MobileNativeChatDraftAnnotation[] {
  const next = notes.filter((note) => note.id !== id)
  return next.length === notes.length ? notes : next
}

/** Drops only submitted (id, updatedAt) revisions so edits or notes added during send survive. */
export function consumeSubmittedMobileAnnotations(
  current: readonly MobileNativeChatDraftAnnotation[],
  submitted: readonly Pick<MobileNativeChatDraftAnnotation, 'id' | 'updatedAt'>[]
): MobileNativeChatDraftAnnotation[] {
  if (submitted.length === 0) {
    return [...current]
  }
  const versions = new Map<string, Set<number>>()
  for (const note of submitted) {
    const existing = versions.get(note.id)
    if (existing) {
      existing.add(note.updatedAt)
    } else {
      versions.set(note.id, new Set([note.updatedAt]))
    }
  }
  return current.filter((note) => !versions.get(note.id)?.has(note.updatedAt))
}

/** Restores submitted notes in insertion order while deduplicating by id, skipping tombstoned ids, and preferring newer local edits. */
export function restoreMobileAnnotations(
  current: readonly MobileNativeChatDraftAnnotation[],
  submitted: readonly MobileNativeChatDraftAnnotation[],
  deletedIds?: ReadonlySet<string>
): MobileNativeChatDraftAnnotation[] {
  if (submitted.length === 0) {
    return [...current]
  }
  const currentById = new Map(current.map((note) => [note.id, note]))
  const seen = new Set<string>()
  const restored: MobileNativeChatDraftAnnotation[] = []
  for (const note of submitted) {
    if (seen.has(note.id) || deletedIds?.has(note.id)) {
      continue
    }
    seen.add(note.id)
    restored.push(currentById.get(note.id) ?? note)
  }
  for (const note of current) {
    if (!seen.has(note.id)) {
      seen.add(note.id)
      restored.push(note)
    }
  }
  return restored
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseMobileNativeChatDraftAnnotation(
  value: Record<string, unknown>
): MobileNativeChatDraftAnnotation | null {
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  const quote = typeof value.quote === 'string' ? sanitizeAnnotationText(value.quote) : ''
  const comment = typeof value.comment === 'string' ? sanitizeAnnotationText(value.comment) : ''
  if (
    !id ||
    !quote ||
    !comment ||
    typeof value.createdAt !== 'number' ||
    !Number.isFinite(value.createdAt) ||
    typeof value.updatedAt !== 'number' ||
    !Number.isFinite(value.updatedAt)
  ) {
    return null
  }
  const replyId = typeof value.replyId === 'string' ? value.replyId.trim() : ''
  return {
    id,
    quote,
    comment,
    ...(replyId ? { replyId } : {}),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt
  }
}

export function parseMobileNativeChatDraftAnnotations(
  value: unknown
): MobileNativeChatDraftAnnotation[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const parsed: MobileNativeChatDraftAnnotation[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      continue
    }
    const annotation = parseMobileNativeChatDraftAnnotation(item)
    if (annotation && !seen.has(annotation.id)) {
      seen.add(annotation.id)
      parsed.push(annotation)
    }
  }
  return parsed
}

/** Explicit slash commands (other than a picked skill) never absorb or consume pending annotations. */
export function isMobileAnnotationExemptCommandDraft(
  draft: string,
  skillOrigin: string | null
): boolean {
  return isSlashCommandDraft(draft) && !isNativeChatPickedSkillDraft(skillOrigin, draft)
}

export function clearMobileNativeChatSelection(): void {
  if (typeof document !== 'undefined') {
    document.getSelection()?.removeAllRanges()
  }
}

export function readSelectedMobileReplyId(): string | undefined {
  if (typeof document === 'undefined') {
    return undefined
  }
  const selection = document.getSelection()
  const anchor = selection?.rangeCount ? selection.getRangeAt(0).commonAncestorContainer : null
  const element = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null)
  const source = element?.closest('[data-reply-id], [data-message-id]')
  const raw =
    source?.getAttribute('data-reply-id') ?? source?.getAttribute('data-message-id') ?? undefined
  const trimmed = raw?.trim()
  return trimmed ? trimmed : undefined
}
