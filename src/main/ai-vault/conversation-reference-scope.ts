import { createHash } from 'node:crypto'
import type {
  ConversationReferencePage,
  ConversationReferenceRead,
  ConversationReferenceRetarget,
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
  change?: Pick<ConversationReferenceRetarget, 'follow' | 'selection' | 'version'>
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

function assertSubset(
  previous: ConversationSelection,
  selection: ConversationSelection,
  messages: SourceMessage[],
  stop: number,
  first: number,
  last: number
): void {
  if (previous.kind !== 'all') {
    const old = bounds(previous, messages, stop)
    if (previous.kind === 'excerpt' && JSON.stringify(previous) !== JSON.stringify(selection)) {
      return changed()
    }
    if (
      selection.kind === 'all' ||
      (selection.kind === 'recent' &&
        (previous.kind !== 'recent' || selection.turns > previous.turns))
    ) {
      return changed()
    }
    if (first < old.first || last > old.last) {
      return changed()
    }
  }
}

function previousSelection({ guard, legacy }: ReferenceScope): ConversationSelection {
  return (
    guard?.selection ??
    (legacy?.fromMessage !== undefined
      ? { kind: 'messages', first: legacy.fromMessage, last: legacy.messageCount - 1 }
      : { kind: 'all' })
  )
}

export function scopedConversationPage(
  id: string,
  identity: string,
  messages: SourceMessage[],
  request: ConversationReferenceRead,
  scope: ReferenceScope,
  cursorRevision = ''
): SourcePage {
  const { guard, change, legacy } = scope
  if (guard && guard.digest !== digest(identity, messages, guard.through)) {
    return changed()
  }
  const previous = previousSelection(scope)
  const mode = guard?.follow ?? (legacy ? 'snapshot' : 'live')
  const stop = mode === 'snapshot' ? (guard?.through ?? legacy!.messageCount) : messages.length
  if (stop > messages.length) {
    return changed()
  }
  const versionOf = (choice: ConversationSelection, n: number) =>
    createHash('sha256')
      .update(JSON.stringify([choice, digest(identity, messages, n)]))
      .digest('hex')
  const before = versionOf(previous, stop)
  if (
    (request.version && request.version !== before) ||
    (change?.version && change.version !== before)
  ) {
    return changed()
  }
  const selection = change?.selection ?? previous
  const follow = change?.follow ?? mode
  const settled = scope.settled ?? messages.length
  const through = change
    ? follow === 'snapshot'
      ? Math.min(settled, stop)
      : messages.length
    : stop
  if (change && !through && follow === 'snapshot') {
    return changed()
  }
  const { first, last } = bounds(selection, messages, through)
  if (change) {
    assertSubset(previous, selection, messages, stop, first, last)
  }
  const anchored = selection.kind === 'messages' || selection.kind === 'excerpt'
  if (change && anchored && last >= settled) {
    return changed()
  }
  const pin = anchored ? last + 1 : Math.min(through, settled)
  const version = change
    ? versionOf(selection, follow === 'snapshot' ? pin : messages.length)
    : before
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
  return {
    ...result,
    version,
    selection,
    follow,
    first,
    ...(last >= 0 ? { last } : {}),
    ...(change
      ? { guard: { selection, follow, through: pin, digest: digest(identity, messages, pin) } }
      : {})
  }
}
