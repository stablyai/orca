import {
  currentDraftScope,
  captureLaunchDraftDestination,
  retainLaunchDraftSource
} from '../../drafts/native-chat-launch-draft-source'
import { insertNativeChatComposerDraftText } from '../../drafts/native-chat-composer-draft-insertion'
// Pending chips outlive composers in memory; completed images persist immediately in their draft.

import { useCallback, useSyncExternalStore } from 'react'
import type { NativeChatComposerImageAttachment } from './native-chat-image-attachment'
import type { NativeChatComposerDraftOwner } from '../../drafts/native-chat-composer-draft-storage'
import { appendNativeChatAttachmentCache } from './native-chat-attachment-draft'
import { formatNativeChatFileReference } from '../../../../../../shared/native-chat/input/composer/agent-image-paste'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import {
  nativeChatDraftScopeTabId,
  structuredAgentSessionIdOfDraftScope
} from '../../drafts/native-chat-draft-scope'
import { resolveNativeChatComposerDraftOwner } from '../../drafts/native-chat-composer-draft-memory'
import {
  chipScopes,
  nativeChatPendingAttachmentScope,
  pendingClipboardImages
} from './native-chat-pending-attachment-scopes'
import * as removedImageStash from '../../composer/editor/native-chat-removed-image-stash'

const EMPTY: readonly NativeChatComposerImageAttachment[] = Object.freeze([])
const pendingCache = new Map<string, readonly NativeChatComposerImageAttachment[]>()
const pendingOwners = new Map<string, NativeChatComposerDraftOwner>()
const listeners = new Map<string, Set<() => void>>()

/** Keep snapshot identity stable until pending chips change. */
export function nativeChatPendingAttachmentSnapshot(
  scopeKey: string
): readonly NativeChatComposerImageAttachment[] {
  return pendingCache.get(currentDraftScope(scopeKey)) ?? EMPTY
}

export function nativeChatComposerHasUserContent(scopeKey: string): boolean {
  const draft = readNativeChatComposerDraft(scopeKey)
  return (
    draft.text.trim() !== '' ||
    draft.images.length > 0 ||
    nativeChatPendingAttachmentSnapshot(scopeKey).length > 0
  )
}

function writePending(scopeKey: string, next: readonly NativeChatComposerImageAttachment[]): void {
  for (const chip of pendingCache.get(scopeKey) ?? []) {
    if (chipScopes.get(chip.id) === scopeKey) {
      chipScopes.delete(chip.id)
    }
  }
  for (const chip of next) {
    chipScopes.set(chip.id, scopeKey)
  }
  if (next.length === 0) {
    pendingCache.delete(scopeKey)
    pendingOwners.delete(scopeKey)
  } else {
    pendingCache.set(scopeKey, next)
  }
  listeners.get(scopeKey)?.forEach((listener) => listener())
}

export function subscribeToNativeChatPendingAttachments(
  scopeKey: string,
  listener: () => void
): () => void {
  const destination = captureLaunchDraftDestination(scopeKey)
  scopeKey = currentDraftScope(scopeKey)
  const member = () => listener()
  const scoped = listeners.get(scopeKey) ?? new Set()
  listeners.set(scopeKey, scoped)
  scoped.add(member)
  return () => {
    const current = listeners.get(destination?.scopeKey ?? scopeKey)
    current?.delete(member)
    if (current?.size === 0) {
      listeners.delete(destination?.scopeKey ?? scopeKey)
    }
  }
}

export function useNativeChatPendingAttachments(
  scopeKey: string
): readonly NativeChatComposerImageAttachment[] {
  const subscribe = useCallback(
    (listener: () => void) => subscribeToNativeChatPendingAttachments(scopeKey, listener),
    [scopeKey]
  )
  return useSyncExternalStore(subscribe, () => nativeChatPendingAttachmentSnapshot(scopeKey))
}

/** Keep preview URLs with the composer that minted them; optional `afterIds` restores original row order. */
export function addNativeChatPendingAttachment(
  scopeKey: string,
  chip: NativeChatComposerImageAttachment,
  afterIds?: readonly string[]
): void {
  // A pending chip is the setup's first input as much as typed text, so it moves with the setup.
  retainLaunchDraftSource(scopeKey)
  scopeKey = currentDraftScope(scopeKey)
  const { previewUrl: _previewUrl, ...pending } = chip
  const owner = resolveNativeChatComposerDraftOwner(scopeKey) ?? pendingOwners.get(scopeKey)
  if (owner) {
    pendingOwners.set(scopeKey, owner)
  }
  const current = nativeChatPendingAttachmentSnapshot(scopeKey)
  writePending(
    scopeKey,
    removedImageStash.insertPendingAtOriginalPosition(
      current,
      afterIds?.length ? readNativeChatComposerDraft(scopeKey).images : EMPTY,
      pending,
      afterIds
    )
  )
}

export function anchorRestoredNativeChatImageInPending(
  scopeKey: string,
  entry: removedImageStash.StashedRemovedImage
): void {
  scopeKey = currentDraftScope(scopeKey)
  const next = removedImageStash.anchorSettledInPendingQueue(
    nativeChatPendingAttachmentSnapshot(scopeKey),
    entry
  )
  if (next) {
    writePending(scopeKey, next)
  }
}

export function takeNativeChatPendingAttachment(
  scopeKey: string,
  id: string
): NativeChatComposerImageAttachment | undefined {
  scopeKey = nativeChatPendingAttachmentScope(scopeKey, id)
  const current = nativeChatPendingAttachmentSnapshot(scopeKey)
  const taken = current.find((attachment) => attachment.id === id && attachment.pending)
  if (taken) {
    writePending(scopeKey, trimSettled(current.filter((attachment) => attachment !== taken)))
  }
  return taken
}

/** A finished image stays in the queue only to keep its place behind a chip attached before it. */
function trimSettled(
  queue: readonly NativeChatComposerImageAttachment[]
): readonly NativeChatComposerImageAttachment[] {
  const waiting = queue.findIndex((chip) => chip.pending)
  return waiting === -1 ? [] : queue.slice(waiting)
}

function heldAfter(
  scopeKey: string,
  queue: readonly NativeChatComposerImageAttachment[],
  index: number
): string | undefined {
  const held = new Set(readNativeChatComposerDraft(scopeKey).images.map(({ id }) => id))
  return queue.slice(index + 1).find(({ id }) => held.has(id))?.id
}

/** Interleave pending chips by attachment order so completion cannot reorder thumbnails or numbers. */
export function nativeChatImageRow<T extends { id: string }>(
  images: readonly T[],
  queue: readonly NativeChatComposerImageAttachment[]
): (T | NativeChatComposerImageAttachment)[] {
  const held = new Set(images.map(({ id }) => id))
  const ahead = new Map<string, NativeChatComposerImageAttachment[]>()
  let waiting: NativeChatComposerImageAttachment[] = []
  for (const chip of queue) {
    if (held.has(chip.id)) {
      ahead.set(chip.id, waiting)
      waiting = []
    } else if (chip.pending) {
      waiting.push(chip)
    }
  }
  return [...images.flatMap((image) => [...(ahead.get(image.id) ?? []), image]), ...waiting]
}

/** Move outstanding operations with their draft; completion resolves by chip identity after the source closes. */
export function moveNativeChatPendingAttachments(from: string, to: string): void {
  const owner =
    pendingOwners.get(to) ?? resolveNativeChatComposerDraftOwner(to) ?? pendingOwners.get(from)
  if (owner) {
    pendingOwners.set(to, owner)
  }
  const pending = pendingCache.get(from) ?? EMPTY
  const held = new Set((pendingCache.get(to) ?? EMPTY).map(({ id }) => id))
  writePending(to, [
    ...(pendingCache.get(to) ?? EMPTY),
    ...pending.filter(({ id }) => !held.has(id))
  ])
  writePending(from, [])
  removedImageStash.moveStashedImageAttachments(from, to)
}

/** Only continuing setup views follow association; ordinary closing editors remain keyed. */
export function moveLaunchPendingAttachmentListeners(from: string, to: string): void {
  const target = listeners.get(to) ?? new Set<() => void>()
  for (const listener of listeners.get(from) ?? []) {
    target.add(listener)
  }
  listeners.delete(from)
  listeners.set(to, target)
}

/** Persist completed images in attachment order; return false if already removed. */
export function settleNativeChatPendingAttachment(
  scopeKey: string,
  id: string,
  path: string,
  connectionId?: string | null
): boolean {
  scopeKey = nativeChatPendingAttachmentScope(scopeKey, id)
  const current = nativeChatPendingAttachmentSnapshot(scopeKey)
  const index = current.findIndex((chip) => chip.id === id && chip.pending)
  if (index === -1) {
    return removedImageStash.settleStashedPendingImage(scopeKey, id, path, connectionId)
  }
  const image = { id, path, ...(connectionId ? { connectionId } : {}) }
  const before = heldAfter(scopeKey, current, index)
  appendToNativeChatComposerDraft(
    scopeKey,
    { images: [image], fromUser: true, ...(before ? { before } : {}) },
    pendingOwners.get(scopeKey)
  )
  writePending(scopeKey, trimSettled(current.map((chip) => (chip.id === id ? image : chip))))
  return true
}

/** Append behind pending chips to preserve paste/drop attachment order. */
export function appendNativeChatAttachmentsAfterPending(
  scopeKey: string,
  images: readonly NativeChatComposerImageAttachment[],
  options?: { fromUser?: boolean }
): void {
  scopeKey = currentDraftScope(scopeKey)
  if (images.length === 0) {
    return
  }
  appendNativeChatAttachmentCache(scopeKey, images, options)
  const current = nativeChatPendingAttachmentSnapshot(scopeKey)
  if (current.length > 0) {
    writePending(scopeKey, [...current, ...images])
  }
}

export function settleNativeChatPendingAttachmentReferences(
  scopeKey: string,
  references: { id: string; path: string }[],
  insert?: (kept: { id: string; path: string }[]) => boolean
): boolean {
  const originalScope = currentDraftScope(scopeKey)
  scopeKey = references.length
    ? nativeChatPendingAttachmentScope(scopeKey, references[0].id)
    : scopeKey
  const owner = pendingOwners.get(scopeKey)
  const kept = references.filter(({ id }) => takeNativeChatPendingAttachment(scopeKey, id))
  if (kept.length === 0) {
    return false
  }
  if (scopeKey !== originalScope || !insert?.(kept)) {
    insertNativeChatComposerDraftText(
      scopeKey,
      kept.map(({ path }) => formatNativeChatFileReference(path)).join(' '),
      { owner, draftOnly: true }
    )
  }
  return true
}

export function clearNativeChatPendingAttachments(
  scopeKey: string,
  keepClipboardImages = false
): void {
  scopeKey = currentDraftScope(scopeKey)
  removedImageStash.clearStashedImageAttachments(scopeKey)
  const pending = pendingCache.get(scopeKey)
  if (pending) {
    writePending(
      scopeKey,
      keepClipboardImages
        ? trimSettled(
            pending.filter((chip) => !chip.pending || pendingClipboardImages.has(chip.id))
          )
        : []
    )
  }
}

export function dropNativeChatPendingAttachmentsWhere(
  matches: (scopeKey: string, owner: NativeChatComposerDraftOwner | undefined) => boolean
): void {
  for (const scopeKey of new Set([
    ...pendingCache.keys(),
    ...listeners.keys(),
    ...removedImageStash.stashedImageScopes()
  ])) {
    if (
      matches(
        scopeKey,
        pendingOwners.get(scopeKey) ?? resolveNativeChatComposerDraftOwner(scopeKey)
      )
    ) {
      writePending(scopeKey, [])
      removedImageStash.clearStashedImageAttachments(scopeKey)
    }
  }
}

/** Drop only closed-tab pane chips; conversation scopes survive tab closure. */
export function dropNativeChatPendingAttachmentsForTab(tabId: string): void {
  dropNativeChatPendingAttachmentsWhere(
    (scopeKey) =>
      structuredAgentSessionIdOfDraftScope(scopeKey) === null &&
      nativeChatDraftScopeTabId(scopeKey) === tabId
  )
}

export function dropNativeChatPendingAttachmentsOwnedBy(owner: NativeChatComposerDraftOwner): void {
  dropNativeChatPendingAttachmentsWhere(
    (_scopeKey, pendingOwner) =>
      pendingOwner?.workspaceId === owner.workspaceId &&
      pendingOwner.executionHostId === owner.executionHostId
  )
}
