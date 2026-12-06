// Holds image attachments removed by inline pill edits so Undo and Cut->Paste can restore them
// within the same composer lifetime without reviving images deleted via thumbnail close or cleared drafts.

import type { NativeChatComposerImageAttachment } from '../../attachments/chips/native-chat-image-attachment'
import {
  chipScopes,
  nativeChatPendingAttachmentScope,
  pendingClipboardImages
} from '../../attachments/chips/native-chat-pending-attachment-scopes'
import {
  captureNativeChatStagedInput,
  isNativeChatStagedFileInScope,
  stageNativeChatDraftFile
} from '../../drafts/native-chat-draft-attachment-staging'
import { currentDraftScope } from '../../drafts/native-chat-launch-draft-source'

export type StashedRemovedImage = {
  kind: 'settled' | 'pending'
  image: NativeChatComposerImageAttachment
  /** Row ids before and after this image when stashed, to restore original row and queue order. */
  beforeIds: readonly string[]
  afterIds: readonly string[]
  releaseStagedLease?: () => void
}

const EMPTY_IDS: ReadonlySet<string> = new Set()
const stashedByScope = new Map<string, Map<string, StashedRemovedImage>>()

function scopeStash(scope: string): Map<string, StashedRemovedImage> {
  let stash = stashedByScope.get(scope)
  if (!stash) {
    stash = new Map()
    stashedByScope.set(scope, stash)
  }
  return stash
}

function captureStagedLease(scope: string, path: string): (() => void) | undefined {
  if (!path || !isNativeChatStagedFileInScope(scope, path)) {
    return undefined
  }
  return captureNativeChatStagedInput(scope, { text: '', attachments: [{ path }] }).release
}

function disposeEntry(scope: string, id: string, entry: StashedRemovedImage): void {
  if (entry.kind === 'pending') {
    if (chipScopes.get(id) === scope) {
      chipScopes.delete(id)
    }
    if (pendingClipboardImages.has(id)) {
      pendingClipboardImages.set(id, 'removed')
    }
  }
  entry.releaseStagedLease?.()
}

export function hasStashedImageAttachments(scopeKey: string): boolean {
  return (stashedByScope.get(currentDraftScope(scopeKey))?.size ?? 0) > 0
}

export function hasStashedImageAttachment(scopeKey: string, id: string): boolean {
  return stashedByScope.get(currentDraftScope(scopeKey))?.has(id) === true
}

export function stashedImageIds(scopeKey: string): ReadonlySet<string> {
  const stash = stashedByScope.get(currentDraftScope(scopeKey))
  return stash && stash.size > 0 ? new Set(stash.keys()) : EMPTY_IDS
}

export function stashedImageScopes(): Iterable<string> {
  return stashedByScope.keys()
}

export function stashSettledImage(
  scopeKey: string,
  image: NativeChatComposerImageAttachment,
  afterIds: readonly string[] = [],
  beforeIds: readonly string[] = []
): void {
  const scope = currentDraftScope(scopeKey)
  const stash = scopeStash(scope)
  const existing = stash.get(image.id)
  if (existing) {
    disposeEntry(scope, image.id, existing)
  }
  const { previewUrl: _previewUrl, ...stored } = image
  stash.set(image.id, {
    kind: 'settled',
    image: stored,
    beforeIds,
    afterIds,
    releaseStagedLease: captureStagedLease(scope, stored.path)
  })
}

export function stashPendingImage(
  scopeKey: string,
  image: NativeChatComposerImageAttachment,
  afterIds: readonly string[] = [],
  beforeIds: readonly string[] = []
): void {
  const scope = nativeChatPendingAttachmentScope(scopeKey, image.id)
  const stash = scopeStash(scope)
  const existing = stash.get(image.id)
  if (existing) {
    disposeEntry(scope, image.id, existing)
  }
  // Keep scope ownership until the in-flight save settles into the stash or is discarded.
  chipScopes.set(image.id, scope)
  stash.set(image.id, { kind: 'pending', image, beforeIds, afterIds })
}

export function takeStashedImage(scopeKey: string, id: string): StashedRemovedImage | undefined {
  const scope = currentDraftScope(scopeKey)
  const stash = stashedByScope.get(scope)
  const entry = stash?.get(id)
  if (!entry || !stash) {
    return undefined
  }
  stash.delete(id)
  if (stash.size === 0) {
    stashedByScope.delete(scope)
  }
  return entry
}

/** Pops stashed entries for `ids` ordered so saved neighbors restore before entries that preceded them. */
export function takeStashedImagesInRestoreOrder(
  scopeKey: string,
  ids: readonly string[]
): StashedRemovedImage[] {
  const taken = ids.flatMap((id) => {
    const entry = takeStashedImage(scopeKey, id)
    return entry ? [entry] : []
  })
  if (taken.length <= 1) {
    return taken
  }
  const byId = new Map(taken.map((entry) => [entry.image.id, entry]))
  const visited = new Set<string>()
  const ordered: StashedRemovedImage[] = []
  const visit = (entry: StashedRemovedImage): void => {
    if (visited.has(entry.image.id)) {
      return
    }
    visited.add(entry.image.id)
    for (const afterId of entry.afterIds) {
      const neighbor = byId.get(afterId)
      if (neighbor) {
        visit(neighbor)
      }
    }
    ordered.push(entry)
  }
  for (const entry of taken) {
    visit(entry)
  }
  return ordered
}

export function settleStashedPendingImage(
  scopeKey: string,
  id: string,
  path: string,
  connectionId?: string | null
): boolean {
  const scope = nativeChatPendingAttachmentScope(scopeKey, id)
  const entry = stashedByScope.get(scope)?.get(id)
  if (!entry || entry.kind !== 'pending') {
    return false
  }
  entry.kind = 'settled'
  entry.image = { id, path, ...(connectionId ? { connectionId } : {}) }
  if (chipScopes.get(id) === scope) {
    chipScopes.delete(id)
  }
  return true
}

export function retainStashedImageLease(scopeKey: string, id: string): void {
  const scope = currentDraftScope(scopeKey)
  const entry = stashedByScope.get(scope)?.get(id)
  if (entry?.kind === 'settled' && !entry.releaseStagedLease) {
    entry.releaseStagedLease = captureStagedLease(scope, entry.image.path)
  }
}

/** Stages a settled attachment as draft-owned, or lease-only when it settled while stashed. */
export function stageSettledImageDraftFile(scopeKey: string, id: string, path: string): void {
  const stashed = hasStashedImageAttachment(scopeKey, id)
  stageNativeChatDraftFile(scopeKey, path, !stashed)
  if (stashed) {
    retainStashedImageLease(scopeKey, id)
  }
}

/** Inserts a restored settled image into a non-empty pending queue when a predecessor is still queued. */
export function anchorSettledInPendingQueue(
  current: readonly NativeChatComposerImageAttachment[],
  entry: StashedRemovedImage
): NativeChatComposerImageAttachment[] | null {
  if (current.length === 0 || current.some((item) => item.id === entry.image.id)) {
    return null
  }
  let insertAfter = -1
  for (let i = entry.beforeIds.length - 1; i >= 0; i--) {
    const index = current.findIndex((item) => item.id === entry.beforeIds[i])
    if (index !== -1) {
      insertAfter = index + 1
      break
    }
  }
  if (insertAfter === -1) {
    return null
  }
  const afterIndex = entry.afterIds
    .map((id) => current.findIndex((item) => item.id === id))
    .find((index) => index !== -1 && index >= insertAfter)
  const insertAt = afterIndex ?? insertAfter
  return [...current.slice(0, insertAt), entry.image, ...current.slice(insertAt)]
}

export function discardStashedImageAttachment(scopeKey: string, id: string): boolean {
  const scope = nativeChatPendingAttachmentScope(scopeKey, id)
  const stash = stashedByScope.get(scope)
  const entry = stash?.get(id)
  if (!entry || !stash) {
    return false
  }
  stash.delete(id)
  if (stash.size === 0) {
    stashedByScope.delete(scope)
  }
  disposeEntry(scope, id, entry)
  return true
}

/** Places a pending chip ahead of its first surviving follower in the pending queue or draft. */
export function insertPendingAtOriginalPosition(
  current: readonly NativeChatComposerImageAttachment[],
  draftImages: readonly NativeChatComposerImageAttachment[],
  pending: NativeChatComposerImageAttachment,
  afterIds?: readonly string[]
): NativeChatComposerImageAttachment[] {
  if (afterIds?.length) {
    for (const afterId of afterIds) {
      const queueIndex = current.findIndex((item) => item.id === afterId)
      if (queueIndex !== -1) {
        return [...current.slice(0, queueIndex), pending, ...current.slice(queueIndex)]
      }
      const draftIndex = draftImages.findIndex((item) => item.id === afterId)
      if (draftIndex !== -1) {
        const earlier = new Set(draftImages.slice(0, draftIndex).map(({ id }) => id))
        const insertAt = current.findLastIndex((item) => earlier.has(item.id)) + 1
        const inQueue = new Set(current.map(({ id }) => id))
        const followers = draftImages.slice(draftIndex).filter(({ id }) => !inQueue.has(id))
        return [...current.slice(0, insertAt), pending, ...followers, ...current.slice(insertAt)]
      }
    }
  }
  return [...current, pending]
}

export function clearStashedImageAttachments(scopeKey: string): void {
  const scope = currentDraftScope(scopeKey)
  const stash = stashedByScope.get(scope)
  if (!stash) {
    return
  }
  stashedByScope.delete(scope)
  for (const [id, entry] of stash) {
    disposeEntry(scope, id, entry)
  }
}

/** Clears a composer's stash on unmount or scope change unless it migrated to a successor scope. */
export function clearOwnedStashedImageAttachments(scopeKey: string): void {
  if (currentDraftScope(scopeKey) === scopeKey) {
    clearStashedImageAttachments(scopeKey)
  }
}

export function moveStashedImageAttachments(from: string, to: string): void {
  if (from === to) {
    return
  }
  const source = stashedByScope.get(from)
  if (!source) {
    return
  }
  stashedByScope.delete(from)
  const target = scopeStash(to)
  for (const [id, entry] of source) {
    if (entry.kind === 'pending') {
      chipScopes.set(id, to)
    }
    if (!target.has(id)) {
      target.set(id, entry)
    } else {
      disposeEntry(from, id, entry)
    }
  }
}
