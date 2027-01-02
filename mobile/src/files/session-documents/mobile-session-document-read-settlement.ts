import { mobileFileMediaIdentityKey, type MobileFileMedia } from '../media/mobile-file-media'
import type { MobileDiffLine } from '../../source-control/review/diff-state/mobile-diff-lines'
import type { FileDocState, MarkdownDocState, ReadyFileDocState } from './session-document-state'

export type PendingMediaRefresh = {
  seq: number
  docKey: string
}

export function claimDocumentRead(sequences: Map<string, number>, tabId: string): number {
  const seq = (sequences.get(tabId) ?? 0) + 1
  sequences.set(tabId, seq)
  return seq
}

export function documentReadIsCurrent(
  sequences: Map<string, number>,
  tabId: string,
  seq: number
): boolean {
  return sequences.get(tabId) === seq
}

export function isRefreshableMediaDoc(
  doc: FileDocState
): doc is Extract<FileDocState, { status: 'ready'; kind: 'media' }> {
  return (
    doc.status === 'ready' &&
    doc.kind === 'media' &&
    /^(audio|video|image)\//.test(doc.media.mimeType)
  )
}

/** Carries a connected Refresh media intent across overlapping automatic reads of the same document. */
export function claimPendingMediaRefresh(
  pending: Map<string, PendingMediaRefresh>,
  tabId: string,
  docKey: string,
  seq: number,
  refreshMedia?: boolean
): number | undefined {
  if (refreshMedia === true) {
    pending.set(tabId, { seq, docKey })
    return seq
  }
  if (refreshMedia === false) {
    pending.delete(tabId)
    return undefined
  }
  const existing = pending.get(tabId)
  if (!existing) {
    return undefined
  }
  if (existing.docKey !== docKey) {
    pending.delete(tabId)
    return undefined
  }
  return existing.seq
}

export function clearPendingMediaRefresh(
  pending: Map<string, PendingMediaRefresh>,
  tabId: string,
  refreshSeq: number | undefined
): void {
  if (refreshSeq !== undefined && pending.get(tabId)?.seq === refreshSeq) {
    pending.delete(tabId)
  }
}

// Keep clean documents visible during refresh; dirty documents reload only after discard.
export function keepMarkdownVisibleDuringRead(current: MarkdownDocState | undefined): boolean {
  return current?.status === 'ready' && !current.isDirty
}

export function keepFileVisibleDuringRead(current: FileDocState | undefined): boolean {
  return current?.status === 'ready'
}

export function installDocumentReadPlaceholder<Doc extends { status: string }>(
  prev: Map<string, Doc>,
  tabId: string,
  loading: Doc,
  keepVisible: (current: Doc | undefined) => boolean
): Map<string, Doc> {
  if (keepVisible(prev.get(tabId))) {
    return prev
  }
  const next = new Map(prev)
  next.set(tabId, loading)
  return next
}

export function commitDocumentRead<Doc extends { status: string }>(
  prev: Map<string, Doc>,
  tabId: string,
  loading: Doc,
  nextDoc: Doc,
  settle: (current: Doc, loading: Doc, nextDoc: Doc) => Doc | undefined
): Map<string, Doc> {
  const current = prev.get(tabId)
  if (!current) {
    return prev
  }
  const settled = settle(current, loading, nextDoc)
  if (!settled || settled === current) {
    return prev
  }
  const next = new Map(prev)
  next.set(tabId, settled)
  return next
}

export function dropClosedDocuments<Doc extends FileDocState | MarkdownDocState>(
  prev: Map<string, Doc>,
  tabs: ReadonlyMap<string, { type: string }>,
  type: 'file' | 'markdown'
): Map<string, Doc> {
  let next: Map<string, Doc> | undefined
  for (const [id, doc] of prev) {
    if (tabs.get(id)?.type === type || ('isDirty' in doc && (doc.isDirty || doc.saving))) {
      continue
    }
    next ??= new Map(prev)
    next.delete(id)
  }
  return next ?? prev
}

/** The note as the computer has it, its unsaved words dropped. */
export function withoutMarkdownEdits(
  prev: Map<string, MarkdownDocState>,
  tabId: string
): Map<string, MarkdownDocState> {
  const doc = prev.get(tabId)
  return doc?.status === 'ready' && doc.isDirty
    ? new Map(prev).set(tabId, {
        ...doc,
        localContent: doc.content,
        localRevision: (doc.localRevision ?? 0) + 1,
        isDirty: false,
        saveError: undefined
      })
    : prev
}

/** Edits and saves made during a reread win; unchanged content and metadata keep the view. */
export function settleMarkdownRead(
  current: MarkdownDocState,
  loading: MarkdownDocState,
  nextDoc: MarkdownDocState,
  visibleAtStart: MarkdownDocState | undefined
): MarkdownDocState | undefined {
  if (current.status === 'ready') {
    if (
      visibleAtStart?.status !== 'ready' ||
      current.localRevision !== visibleAtStart.localRevision ||
      current.content !== visibleAtStart.content ||
      current.localContent !== visibleAtStart.localContent ||
      current.baseVersion !== visibleAtStart.baseVersion ||
      current.isDirty ||
      current.saving ||
      nextDoc.status !== 'ready'
    ) {
      return undefined
    }
    // A snapshot received during the read may describe a newer desktop edit than its reply.
    const refreshed =
      current !== visibleAtStart && current.stale && !nextDoc.stale
        ? { ...nextDoc, stale: true }
        : nextDoc
    if (
      (
        [
          'content',
          'localContent',
          'baseVersion',
          'isDirty',
          'editable',
          'stale',
          'readOnlyReason',
          'truncated',
          'byteLength',
          'saving',
          'saveError',
          'conflict'
        ] as const
      ).every((field) => current[field] === refreshed[field])
    ) {
      return undefined
    }
    return current.localRevision === undefined
      ? refreshed
      : { ...refreshed, localRevision: current.localRevision }
  }
  if (current !== loading) {
    return undefined
  }
  return nextDoc
}

export function settleFileRead(
  current: FileDocState,
  loading: FileDocState,
  nextDoc: FileDocState,
  refreshSeq?: number
): FileDocState | undefined {
  if (current.status !== 'ready' && current !== loading) {
    return undefined
  }
  if (refreshSeq !== undefined && isRefreshableMediaDoc(nextDoc)) {
    if (
      current.status === 'ready' &&
      current.kind === 'media' &&
      sameMedia(current.media, nextDoc.media) &&
      (current.refreshSeq ?? 0) >= refreshSeq
    ) {
      return undefined
    }
    return { ...nextDoc, refreshSeq }
  }
  if (
    current.status === 'ready' &&
    (nextDoc.status !== 'ready' || readyFileDocsMatch(current, nextDoc))
  ) {
    return undefined
  }
  return nextDoc
}

function readyFileDocsMatch(current: ReadyFileDocState, next: FileDocState): boolean {
  if (next.status !== 'ready' || current.kind !== next.kind) {
    return false
  }
  switch (current.kind) {
    case 'file':
      return (
        next.kind === 'file' &&
        current.content === next.content &&
        current.truncated === next.truncated &&
        current.byteLength === next.byteLength
      )
    case 'html':
      return next.kind === 'html' && current.content === next.content
    case 'svg':
      return (
        next.kind === 'svg' &&
        current.content === next.content &&
        current.truncated === next.truncated
      )
    case 'image':
      return next.kind === 'image' && current.dataUri === next.dataUri
    case 'media':
      return next.kind === 'media' && sameMedia(current.media, next.media)
    case 'diff':
      return (
        next.kind === 'diff' &&
        current.truncated === next.truncated &&
        sameDiffLines(current.lines, next.lines)
      )
  }
}

function sameMedia(current: MobileFileMedia, next: MobileFileMedia): boolean {
  return mobileFileMediaIdentityKey(current) === mobileFileMediaIdentityKey(next)
}

function sameDiffLines(
  current: readonly MobileDiffLine[],
  next: readonly MobileDiffLine[]
): boolean {
  if (current.length !== next.length) {
    return false
  }
  return current.every((line, index) => {
    const other = next[index]
    return (
      line.kind === other?.kind &&
      line.text === other?.text &&
      line.oldLineNumber === other?.oldLineNumber &&
      line.newLineNumber === other?.newLineNumber
    )
  })
}
