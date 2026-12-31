import { createHash } from 'node:crypto'
import type {
  ConversationReferencePage,
  ConversationReferenceRead,
  ConversationSelection
} from '#shared/conversation-reference'
import type { TranscriptMessage } from './transcripts/session-transcript-consumers'
import { collectConversationReferencePage } from './conversation-reference-page'
import type {
  ConversationSourceGuard,
  ConversationReferenceCut
} from './conversation-reference-store'

export type SourceMessage = TranscriptMessage & { id?: string }
export type ReferenceScope = {
  guard?: ConversationSourceGuard
  creating?: boolean
  legacy?: ConversationReferenceCut
  settled?: number
}
export type SourcePage = Omit<ConversationReferencePage, 'reference'> & {
  guard?: ConversationSourceGuard
}

function changed(): never {
  throw new Error('The source changed. Attach the intended conversation again.')
}
function digest(identity: string, messages: SourceMessage[], through: number): string {
  if (through > messages.length) {
    return changed()
  }
  const hash = createHash('sha256').update(identity)
  for (let i = 0; i < through; i++) {
    const m = messages[i]!
    hash.update(JSON.stringify([m.id, m.role, m.timestamp, m.text, m.textTruncated]))
  }
  return hash.digest('hex')
}

function bounds(selection: ConversationSelection, messages: SourceMessage[], through: number) {
  let first = 0
  let last = through - 1
  switch (selection.kind) {
    case 'recent': {
      let left = selection.turns
      for (let i = last; i >= 0; i--) {
        if (messages[i]!.role === 'user' && --left === 0) {
          first = i
          break
        }
      }
      break
    }
    case 'messages':
      first = selection.first
      last = selection.last
      break
    case 'excerpt':
      first = last = selection.message
      break
    case 'all':
      break
  }
  if (
    last >= through ||
    (last < first && selection.kind !== 'all' && selection.kind !== 'recent')
  ) {
    return changed()
  }
  return { first, last }
}

function clipped(m: SourceMessage, selection: ConversationSelection): SourceMessage {
  if (selection.kind !== 'excerpt') {
    return m
  }
  const { start, end } = selection
  if (
    start >= end ||
    end > m.text.length ||
    [start, end].some((i) => /[\uDC00-\uDFFF]/.test(m.text.charAt(i)))
  ) {
    return changed()
  }
  return { ...m, text: m.text.slice(start, end) }
}

function savedSelection({ guard, legacy }: ReferenceScope): ConversationSelection {
  return (
    guard?.selection ??
    (legacy?.fromMessage !== undefined
      ? { kind: 'messages', first: legacy.fromMessage, last: legacy.messageCount - 1 }
      : { kind: 'all' })
  )
}

function citationLength(request: ConversationReferenceRead, length: number): number {
  if (request.versionThrough === undefined) {
    return length
  }
  // A receipt can verify its original prefix, never continue a stale cursor or search.
  if (
    !request.version ||
    request.limit !== 1 ||
    request.fromMessage === undefined ||
    request.textOffset === undefined ||
    request.cursor ||
    request.query
  ) {
    return changed()
  }
  return request.versionThrough
}

export function scopedConversationPage(
  id: string,
  identity: string,
  messages: SourceMessage[],
  request: ConversationReferenceRead,
  scope: ReferenceScope,
  cursorRevision = ''
): SourcePage {
  const { guard, legacy } = scope
  if (guard && guard.digest !== digest(identity, messages, guard.through)) {
    return changed()
  }
  const selection = savedSelection(scope)
  const follow = guard?.follow ?? (legacy ? 'snapshot' : 'live')
  const through =
    follow === 'snapshot'
      ? (guard?.through ?? legacy!.messageCount)
      : selection.kind === 'all'
        ? citationLength(request, messages.length)
        : messages.length
  const contents = digest(identity, messages, through)
  const version = createHash('sha256')
    .update(JSON.stringify([selection, contents]))
    .digest('hex')
  if (request.version && request.version !== version) {
    return changed()
  }
  const { first, last } = bounds(selection, messages, through)
  const page = collectConversationReferencePage(
    id,
    // File changes invalidate a continuation without moving a pinned excerpt or its citations.
    version + cursorRevision,
    request,
    first,
    selection.kind === 'excerpt' ? selection.start : 0
  )
  for (let i = first; i <= last; i++) {
    page.push(clipped(messages[i]!, selection))
  }
  const result = page.finish()
  for (const part of result.messages) {
    const m = messages[part.messageIndex]!
    part.position = createHash('sha256')
      .update(JSON.stringify([identity, part.messageIndex, m.id, m.role, m.timestamp, m.text]))
      .digest('hex')
  }
  const settled = scope.settled ?? messages.length
  return {
    ...result,
    version,
    selection,
    follow,
    first,
    ...(last >= 0 ? { last } : {}),
    ...(scope.creating
      ? {
          guard: {
            selection: { kind: 'all' as const },
            follow: 'live' as const,
            through: settled,
            digest: settled === through ? contents : digest(identity, messages, settled)
          }
        }
      : {})
  }
}
