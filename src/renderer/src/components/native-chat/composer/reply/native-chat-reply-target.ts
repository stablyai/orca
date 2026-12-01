// A message the next send replies to, kept per draft scope apart from the draft record so the
// draft schema stays unchanged; small and bounded, so localStorage holds it across reloads.

import { useSyncExternalStore } from 'react'
import type { NativeChatComposerDraftOwner } from '../../drafts/native-chat-composer-draft-storage'
import { nativeChatReplyExcerpt, nativeChatReplyQuoteOf } from './native-chat-reply-quote'
import {
  adoptableNativeChatReplyChanges,
  isNativeChatReplyStored,
  readCurrentStoredNativeChatReplyTargets,
  readStoredNativeChatReplyTargets,
  subscribeToStoredNativeChatReplyTargets,
  writeStoredNativeChatReplyTargets
} from './native-chat-reply-target-storage'
import { resolveNativeChatComposerDraftOwner } from '../../drafts/native-chat-composer-draft-memory'

export type NativeChatReplyTarget = {
  /** Unique per Reply click: a send consumes only the target it captured, never a newer one. */
  readonly id: string
  /** The message Reply was picked on, which the strip can jump to. Empty for a reply rebuilt from
   *  sent text (Rewind, Edit, a queued edit, a returned send): it keeps its quote but names no message. */
  readonly messageId: string
  readonly author: 'agent' | 'user'
  /** The agent name a restored quote was written with, kept when it is sent again. */
  readonly agentLabel?: string
  /** The workspace whose chat this is, so removing the workspace forgets the reply. */
  readonly owner?: NativeChatComposerDraftOwner
  /** What the strip shows and the quote carries; the agent already holds the full message. */
  readonly excerpt: string
}

/** Scopes remembered at once; older targets are dropped first. */
export const NATIVE_CHAT_REPLY_TARGETS_MAX = 30

const targets = new Map<string, NativeChatReplyTarget>()
const listeners = new Map<string, Set<() => void>>()
/** Scopes whose last reply the user cancelled, so the strip can say so; a send clears silently. */
const cancelled = new Set<string>()
/** Bumped whenever a scope's reply is decided (picked, cancelled, deleted); a failed send may put its
 *  reply back only while nothing has decided since it took it. */
const custody = new Map<string, number>()
/** Who owns each scope's reply, kept after a send takes it so deleting the workspace still decides it. */
const custodyOwners = new Map<string, NativeChatComposerDraftOwner>()
/** Scopes that live only while an editor is open (a queued-message edit): never saved, released on close. */
const ephemeral = new Set<string>()
const decide = (scopeKey: string): void => {
  custody.set(scopeKey, (custody.get(scopeKey) ?? 0) + 1)
}

export function nativeChatReplyCustody(scopeKey: string): number {
  return custody.get(scopeKey) ?? 0
}
let loaded = false
/** Old-format replies loaded but not yet confirmed written under the current key. */
let legacyPending = false
/** Stops taking other windows' saved replies; set on the first read. */
let stopAdopting: (() => void) | null = null
let sequence = 0

function load(): void {
  if (loaded) {
    return
  }
  loaded = true
  stopAdopting ??= subscribeToStoredNativeChatReplyTargets(adoptStored)
  const stored = readStoredNativeChatReplyTargets(NATIVE_CHAT_REPLY_TARGETS_MAX)
  for (const [scopeKey, target] of stored.entries) {
    targets.set(scopeKey, target)
    // Tracked like a reply picked this session, so deleting its chat still fences a pending send.
    custody.set(scopeKey, custody.get(scopeKey) ?? 0)
    if (target.owner) {
      custodyOwners.set(scopeKey, target.owner)
    }
  }
  if (stored.legacyFound) {
    // The old key goes only once the current one holds its replies; until then a reload reads it again.
    legacyPending = true
    save()
  }
}

/** Writes these scopes' replies (every one when omitted) over what storage holds, so another
 *  window's replies stay; a scope with no reply here is removed there. Quota or blocked storage: the targets still work for this session. */
function save(scopeKeys?: readonly string[]): void {
  const changed = (scopeKeys ?? []).filter((key) => !ephemeral.has(key))
  // A full save, or one while old-format replies wait to move, also writes the other chats, but only
  // where storage has none, so dropping that record loses none and another window's newer choice stays.
  const fill =
    !scopeKeys || legacyPending
      ? [...targets.keys()].filter((key) => !ephemeral.has(key) && !changed.includes(key))
      : []
  const max = NATIVE_CHAT_REPLY_TARGETS_MAX
  const done = writeStoredNativeChatReplyTargets(targets, { changed, fill }, max, legacyPending)
  legacyPending = legacyPending && !done
}

/** Saves after a change to these scopes, unless they are all editor-only and so never stored. */
function saveFor(scopeKeys: readonly string[]): void {
  if (scopeKeys.some((key) => !ephemeral.has(key))) {
    save(scopeKeys)
  }
}

/** Another window saved: take its picks, cancels and sends for each chat that save changed, but only
 *  while this window still holds what that save replaced, and only as storage holds it now. Each change
 *  taken is a decision, so a send in flight never puts its reply back over it. `before` null: that
 *  window cleared storage, so every chat here follows what storage holds now. */
function adoptStored(
  before: readonly [string, NativeChatReplyTarget][] | null,
  after: readonly [string, NativeChatReplyTarget][]
): void {
  for (const [key, next] of adoptableNativeChatReplyChanges(
    before ?? [...targets],
    after,
    targets,
    readCurrentStoredNativeChatReplyTargets()
  )) {
    if (ephemeral.has(key)) {
      continue
    }
    targets.delete(key)
    if (next) {
      targets.set(key, next)
      if (next.owner) {
        custodyOwners.set(key, next.owner)
      }
    }
    decide(key)
    cancelled.delete(key)
    notify(key)
  }
}

function notify(scopeKey: string): void {
  for (const listener of listeners.get(scopeKey) ?? []) {
    listener()
  }
}

export function createNativeChatReplyTarget(
  message: Omit<NativeChatReplyTarget, 'id' | 'excerpt'> & { text: string }
): NativeChatReplyTarget {
  sequence += 1
  return {
    id: `${Date.now().toString(36)}-${sequence}`,
    messageId: message.messageId,
    author: message.author,
    excerpt: nativeChatReplyExcerpt(message.text)
  }
}

export function readNativeChatReplyTarget(scopeKey: string): NativeChatReplyTarget | null {
  load()
  return targets.get(scopeKey) ?? null
}

/** `ephemeral`: the scope lives only while an editor is open, so its reply is never saved. */
export function setNativeChatReplyTarget(
  scopeKey: string,
  target: NativeChatReplyTarget,
  options: { ephemeral?: boolean } = {}
): void {
  load()
  decide(scopeKey)
  cancelled.delete(scopeKey)
  if (options.ephemeral) {
    ephemeral.add(scopeKey)
  }
  // Every reply belongs to its chat's workspace, including one rebuilt from sent text, so removing
  // the workspace forgets it.
  const owner = target.owner ?? resolveNativeChatComposerDraftOwner(scopeKey)
  targets.delete(scopeKey)
  targets.set(scopeKey, owner && !target.owner ? { ...target, owner } : target)
  if (owner) {
    custodyOwners.set(scopeKey, owner)
  }
  // Only saved replies count toward the cap: an editor's reply never pushes out a chat's.
  const durable = [...targets.keys()].filter((key) => !ephemeral.has(key))
  const evicted = durable.slice(0, Math.max(0, durable.length - NATIVE_CHAT_REPLY_TARGETS_MAX))
  for (const key of evicted) {
    targets.delete(key)
  }
  saveFor([scopeKey, ...evicted])
  notify(scopeKey)
  // A mounted strip for a dropped scope must not keep showing a reply the send can no longer read.
  for (const key of evicted) {
    notify(key)
  }
}

/** The user dropped the reply (Cancel or Esc); true when there was one. */
export function cancelNativeChatReplyTarget(scopeKey: string): boolean {
  const current = readNativeChatReplyTarget(scopeKey)
  if (!current) {
    return false
  }
  clearNativeChatReplyTarget(scopeKey, current.id)
  decide(scopeKey)
  cancelled.add(scopeKey)
  return true
}

export function nativeChatReplyWasCancelled(scopeKey: string): boolean {
  return cancelled.has(scopeKey)
}

/** Esc in a message box: drops that box's reply, if it has one, before anything else Esc does there. */
export function cancelNativeChatReplyFrom(target: EventTarget | null): boolean {
  const scopeKey =
    target instanceof Element
      ? target.closest<HTMLElement>('[data-native-chat-composer-scope]')?.dataset
          .nativeChatComposerScope
      : undefined
  return scopeKey ? cancelNativeChatReplyTarget(scopeKey) : false
}

/** Puts back a reply a refused send had taken, unless its reply was decided since `takenAt`
 *  (another picked or cancelled, or the chat deleted). Without `takenAt` (words handed back to the
 *  box), only into an empty slot. Never over a reply another window saved for this chat whose event
 *  has not arrived yet. True when the scope now holds this reply. */
export function restoreNativeChatReplyTarget(
  scopeKey: string,
  target: NativeChatReplyTarget,
  takenAt?: number
): boolean {
  const current = readNativeChatReplyTarget(scopeKey)
  if (!current && !ephemeral.has(scopeKey) && isNativeChatReplyStored(scopeKey)) {
    return false
  }
  if (takenAt === undefined && current) {
    // Words handed back into a box that already has a reply. Only the same quote, itself rebuilt
    // from sent text, is already there. A live Reply may be another message with the same words,
    // so against one, as against any other quote, the words keep their quote.
    return (
      !current.messageId &&
      current.author === target.author &&
      current.excerpt === target.excerpt &&
      current.agentLabel === target.agentLabel
    )
  }
  if (takenAt !== undefined && nativeChatReplyCustody(scopeKey) !== takenAt) {
    return false
  }
  setNativeChatReplyTarget(scopeKey, target)
  return true
}

/** A send left the box: it takes the reply it quoted (if still that one) and ends any "Reply cancelled"
 *  notice. True when it took the reply. */
export function settleNativeChatReplySend(scopeKey: string, replyId?: string): boolean {
  const hadNotice = cancelled.delete(scopeKey)
  const took = replyId !== undefined && clearNativeChatReplyTarget(scopeKey, replyId)
  if (hadNotice && !took) {
    notify(scopeKey)
  }
  return took
}

/** Forgets replies for drafts that are deleted, such as a closed chat or removed workspace; a pending
 *  send in those chats can no longer put its reply back. */
export function clearNativeChatReplyTargetsWhere(
  matches: (scopeKey: string, owner: NativeChatComposerDraftOwner | undefined) => boolean
): void {
  load()
  for (const key of custody.keys()) {
    if (matches(key, targets.get(key)?.owner ?? custodyOwners.get(key))) {
      decide(key)
      custodyOwners.delete(key)
    }
  }
  const removed = [...targets]
    .filter(([key, target]) => matches(key, target.owner))
    .map(([key]) => key)
  if (removed.length === 0) {
    return
  }
  for (const key of removed) {
    targets.delete(key)
  }
  saveFor(removed)
  for (const key of removed) {
    notify(key)
  }
}

/** An editor-only scope closed: its reply and all bookkeeping go; nothing can be sent from it any more. */
export function releaseNativeChatReplyScope(scopeKey: string): void {
  load()
  const had = targets.delete(scopeKey)
  custody.delete(scopeKey)
  custodyOwners.delete(scopeKey)
  cancelled.delete(scopeKey)
  if (had) {
    saveFor([scopeKey])
    notify(scopeKey)
  }
  ephemeral.delete(scopeKey)
}

/** Clears the scope's target; with `id`, only when it is still that target, so a newer Reply survives a send. */
export function clearNativeChatReplyTarget(scopeKey: string, id?: string): boolean {
  load()
  const current = targets.get(scopeKey)
  if (!current || (id !== undefined && current.id !== id)) {
    return false
  }
  cancelled.delete(scopeKey)
  targets.delete(scopeKey)
  saveFor([scopeKey])
  notify(scopeKey)
  return true
}

/** Calls `listener` whenever the scope's reply is picked, cancelled, restored or cleared. */
export function subscribeToNativeChatReplyTarget(
  scopeKey: string,
  listener: () => void
): () => void {
  let set = listeners.get(scopeKey)
  if (!set) {
    set = new Set()
    listeners.set(scopeKey, set)
  }
  set.add(listener)
  return () => {
    set.delete(listener)
    if (set.size === 0) {
      listeners.delete(scopeKey)
    }
  }
}

export function useNativeChatReplyTarget(scopeKey: string): NativeChatReplyTarget | null {
  return useSyncExternalStore(
    (listener) => subscribeToNativeChatReplyTarget(scopeKey, listener),
    () => readNativeChatReplyTarget(scopeKey)
  )
}

/** Splits a sent reply back into the user's words and the reply it carried, so they can be edited
 *  again. The reply keeps its quote but names no message, so it offers no jump to one. */
export function nativeChatReplyTargetFromSentText(text: string): {
  rest: string
  target: NativeChatReplyTarget | null
} {
  const quote = nativeChatReplyQuoteOf(text)
  if (!quote) {
    return { rest: text, target: null }
  }
  sequence += 1
  return {
    rest: quote.rest,
    target: {
      id: `${Date.now().toString(36)}-${sequence}`,
      messageId: '',
      author: quote.author,
      ...(quote.label ? { agentLabel: quote.label } : {}),
      excerpt: quote.excerpt
    }
  }
}

/** Test-only: forget all targets and reload from storage on next read. */
export function resetNativeChatReplyTargetsForTests(): void {
  targets.clear()
  custody.clear()
  custodyOwners.clear()
  ephemeral.clear()
  cancelled.clear()
  listeners.clear()
  loaded = false
  legacyPending = false
  stopAdopting?.()
  stopAdopting = null
}
