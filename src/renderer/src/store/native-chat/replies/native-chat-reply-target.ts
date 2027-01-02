// A message the next send replies to, kept per draft scope apart from the draft record so the
// draft schema stays unchanged. Each window keeps the unsent replies picked in it in memory. A
// chat's or group's is also saved, and read back once when a window's drafts load; a reply read back
// is dropped when another window ends or replaces it.

import { useSyncExternalStore } from 'react'
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  checkpointNativeChatComposerDraft,
  persistNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  draftScopeOfReplyTarget,
  replyTargetDraftScopeKey
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import type { NativeChatComposerDraftOwner } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { nativeChatReplyExcerpt, nativeChatReplyQuoteOf } from './native-chat-reply-quote'
import {
  installNativeChatDraftRecord,
  nextSavedAt,
  records,
  resolveNativeChatComposerDraftOwner,
  subscribeToNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'

/** The message Reply was picked on. */
export type NativeChatReplySource = {
  messageId: string
  author: 'agent' | 'user'
  text: string
  /** A group member's answer: the reply addresses that bot and quotes it by name. */
  botId?: string
  botName?: string
}

export type NativeChatReplyTarget = {
  /** Unique per Reply click: a send consumes only the target it captured, never a newer one. */
  readonly id: string
  /** The message Reply was picked on, which the strip can jump to. Empty for a reply rebuilt from
   *  sent text (Rewind, Edit, a queued edit, a returned send): it keeps its quote but names no message. */
  readonly messageId: string
  readonly author: 'agent' | 'user'
  /** The original speaker's name, even if a different agent will answer. */
  readonly agentLabel?: string
  /** A live group reply addresses the member by id, even after a rename. */
  readonly groupBotId?: string
  /** The workspace whose chat this is, so removing the workspace forgets the reply. */
  readonly owner?: NativeChatComposerDraftOwner
  /** What the strip shows and the quote carries; the agent already holds the full message. */
  readonly excerpt: string
}

/** Scopes remembered at once; older targets are dropped first. */
const NATIVE_CHAT_REPLY_TARGETS_MAX = 30

const targets = new Map<string, NativeChatReplyTarget>()
const listeners = new Map<string, Set<() => void>>()
/** Scopes whose last reply the user cancelled, so the strip can say so; a send clears silently. */
const cancelled = new Set<string>()
/** Bumped whenever a scope's reply is decided (picked, cancelled, deleted); a failed send may put its
 *  reply back only while nothing has decided since it took it. */
const custody = new Map<string, number>()
/** Who owns each scope's reply, kept after a send takes it so deleting the workspace still decides it. */
const custodyOwners = new Map<string, NativeChatComposerDraftOwner>()
/** Scopes that live only while an editor is open (a queued-message edit): released on close. */
const ephemeral = new Set<string>()
/** Ends the watch on the saved copy of each scope's read-back reply. */
const followed = new Map<string, () => void>()
const decide = (scopeKey: string): void => {
  custody.set(scopeKey, (custody.get(scopeKey) ?? 0) + 1)
}

export function nativeChatReplyCustody(scopeKey: string): number {
  return custody.get(scopeKey) ?? 0
}
let sequence = 0

function notify(scopeKey: string): void {
  for (const listener of listeners.get(scopeKey) ?? []) {
    listener()
  }
}

export function createNativeChatReplyTarget(message: NativeChatReplySource): NativeChatReplyTarget {
  sequence += 1
  return {
    id: `${Date.now().toString(36)}-${sequence}`,
    messageId: message.messageId,
    author: message.author,
    agentLabel: message.botName,
    groupBotId: message.botId,
    excerpt: nativeChatReplyExcerpt(message.text)
  }
}

const SavedReply = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    messageId: z.string(),
    author: z.enum(['agent', 'user']),
    agentLabel: z.string().optional(),
    groupBotId: z.string().optional(),
    excerpt: z.string()
  })
)

function parseSavedReply(text: string): NativeChatReplyTarget | undefined {
  try {
    return SavedReply.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

function saveReply(scopeKey: string, target: NativeChatReplyTarget): void {
  const savedKey = replyTargetDraftScopeKey(scopeKey)
  if (savedKey) {
    const { owner, ...reply } = target
    installNativeChatDraftRecord(savedKey, {
      text: JSON.stringify(reply),
      images: [],
      savedAt: nextSavedAt(),
      ...(owner ? { owner } : {})
    })
    persistNativeChatComposerDraft(savedKey, 'immediate')
  }
}

/** True once the scope's reply outlives a crash, so its source can be deleted. */
export function checkpointNativeChatReplyTarget(scopeKey: string): boolean {
  const savedKey = replyTargetDraftScopeKey(scopeKey)
  return savedKey !== null && checkpointNativeChatComposerDraft(savedKey)
}

function removeSavedReply(scopeKey: string): void {
  const savedKey = replyTargetDraftScopeKey(scopeKey)
  if (savedKey && records.has(savedKey)) {
    installNativeChatDraftRecord(savedKey)
    persistNativeChatComposerDraft(savedKey, 'immediate')
  }
}

function stopFollowingSavedReply(scopeKey: string): void {
  followed.get(scopeKey)?.()
  followed.delete(scopeKey)
}

/** Drops this window's reply and its saved copy, but not one another window has saved since. */
function forgetReply(scopeKey: string): void {
  const target = targets.get(scopeKey)
  stopFollowingSavedReply(scopeKey)
  targets.delete(scopeKey)
  const savedKey = replyTargetDraftScopeKey(scopeKey)
  const saved = savedKey && records.get(savedKey)
  if (target && saved && parseSavedReply(saved.text)?.id === target.id) {
    removeSavedReply(scopeKey)
  }
}

/** A reply read back is only a copy: it goes once another window sends, cancels or replaces it. */
function followSavedReply(savedKey: string, scopeKey: string, id: string): void {
  const stop = subscribeToNativeChatComposerDraft(savedKey, () => {
    const saved = records.get(savedKey)
    if (saved && parseSavedReply(saved.text)?.id === id) {
      return
    }
    stopFollowingSavedReply(scopeKey)
    targets.delete(scopeKey)
    notify(scopeKey)
  })
  followed.set(scopeKey, stop)
}

/** Takes over the replies an earlier run saved, once, except where this window already decided. */
export function restoreSavedNativeChatReplies(): void {
  const saved = [...records]
    .filter(([key]) => draftScopeOfReplyTarget(key) !== null)
    .sort(([, a], [, b]) => a.savedAt - b.savedAt)
  for (const [key, { text, owner }] of saved) {
    const scopeKey = draftScopeOfReplyTarget(key)
    const reply = parseSavedReply(text)
    if (scopeKey === null || !reply || custody.has(scopeKey)) {
      continue
    }
    // Decided, so removing the workspace also stops a refused send from putting it back.
    decide(scopeKey)
    targets.set(scopeKey, owner ? { ...reply, owner } : reply)
    if (owner) {
      custodyOwners.set(scopeKey, owner)
    }
    followSavedReply(key, scopeKey, reply.id)
    notify(scopeKey)
  }
}

export function readNativeChatReplyTarget(scopeKey: string): NativeChatReplyTarget | null {
  return targets.get(scopeKey) ?? null
}

/** `ephemeral`: the scope lives only while an editor is open, so its reply is never saved. */
export function setNativeChatReplyTarget(
  scopeKey: string,
  target: NativeChatReplyTarget,
  options: { ephemeral?: boolean } = {}
): void {
  decide(scopeKey)
  cancelled.delete(scopeKey)
  if (options.ephemeral) {
    ephemeral.add(scopeKey)
  }
  // Every reply belongs to its chat's workspace, including one rebuilt from sent text, so removing
  // the workspace forgets it.
  const owner = target.owner ?? resolveNativeChatComposerDraftOwner(scopeKey)
  stopFollowingSavedReply(scopeKey)
  targets.delete(scopeKey)
  const held = owner && !target.owner ? { ...target, owner } : target
  targets.set(scopeKey, held)
  saveReply(scopeKey, held)
  if (owner) {
    custodyOwners.set(scopeKey, owner)
  }
  // Only chats' replies count toward the cap: an editor's reply never pushes out a chat's.
  const durable = [...targets.keys()].filter((key) => !ephemeral.has(key))
  const evicted = durable.slice(0, Math.max(0, durable.length - NATIVE_CHAT_REPLY_TARGETS_MAX))
  for (const key of evicted) {
    forgetReply(key)
  }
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
 *  box), only into an empty slot. True when the scope now holds this reply. */
export function restoreNativeChatReplyTarget(
  scopeKey: string,
  target: NativeChatReplyTarget,
  takenAt?: number
): boolean {
  const current = readNativeChatReplyTarget(scopeKey)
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
  // The saved reply belonged to the sent words, even when another window picked it.
  if (!targets.has(scopeKey)) {
    removeSavedReply(scopeKey)
  }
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
    forgetReply(key)
  }
  for (const key of removed) {
    notify(key)
  }
}

/** An editor-only scope closed: its reply and all bookkeeping go; nothing can be sent from it any more. */
export function releaseNativeChatReplyScope(scopeKey: string): void {
  stopFollowingSavedReply(scopeKey)
  const had = targets.delete(scopeKey)
  custody.delete(scopeKey)
  custodyOwners.delete(scopeKey)
  cancelled.delete(scopeKey)
  if (had) {
    notify(scopeKey)
  }
  ephemeral.delete(scopeKey)
}

/** Clears the scope's target; with `id`, only when it is still that target, so a newer Reply survives a send. */
export function clearNativeChatReplyTarget(scopeKey: string, id?: string): boolean {
  const current = targets.get(scopeKey)
  if (!current || (id !== undefined && current.id !== id)) {
    return false
  }
  cancelled.delete(scopeKey)
  forgetReply(scopeKey)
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

/** Test-only: forget all targets, as a fresh window starts. */
export function resetNativeChatReplyTargetsForTests(): void {
  for (const scopeKey of followed.keys()) {
    stopFollowingSavedReply(scopeKey)
  }
  targets.clear()
  custody.clear()
  custodyOwners.clear()
  ephemeral.clear()
  cancelled.clear()
  listeners.clear()
}
