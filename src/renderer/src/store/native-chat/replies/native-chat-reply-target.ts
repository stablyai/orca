// A message the next send replies to, kept per draft scope apart from the draft record so the
// draft schema stays unchanged. A chat's or group's is saved beside its draft, so it outlives a reload,
// a restart or a move to another window as the draft does. A pane's address can change, so its reply
// stays in this window's memory.

import { useMemo, useSyncExternalStore } from 'react'
import * as z from 'zod'
import { BOT_GROUP_DRAFT_SCOPE_PREFIX } from '#shared/native-chat/input/drafts/draft-namespace'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  subscribeToNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  replyTargetDraftScopeKey,
  structuredAgentSessionIdOfDraftScope
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'
import type { NativeChatComposerDraftOwner } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { nativeChatReplyExcerpt, nativeChatReplyQuoteOf } from './native-chat-reply-quote'
import { resolveNativeChatComposerDraftOwner } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'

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
/** Scopes that live only while an editor is open (a queued-message edit): released on close. */
const ephemeral = new Set<string>()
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

/** Where the scope's reply is saved; null when it stays in `targets`. */
function savedReplyScope(scopeKey: string): string | null {
  const conversationId = scopeKey.startsWith(BOT_GROUP_DRAFT_SCOPE_PREFIX)
    ? scopeKey.slice(BOT_GROUP_DRAFT_SCOPE_PREFIX.length)
    : structuredAgentSessionIdOfDraftScope(scopeKey)
  return conversationId === null ? null : replyTargetDraftScopeKey(conversationId)
}

/** The scope's reply as it is kept: the saved text, or the one in this window's memory. */
function heldReply(scopeKey: string): NativeChatReplyTarget | string | null {
  const savedScope = savedReplyScope(scopeKey)
  return savedScope ? readNativeChatDraftCache(savedScope) : (targets.get(scopeKey) ?? null)
}

function parseHeldReply(held: NativeChatReplyTarget | string | null): NativeChatReplyTarget | null {
  if (typeof held !== 'string') {
    return held
  }
  try {
    return (held && SavedReply.safeParse(JSON.parse(held)).data) || null
  } catch {
    return null
  }
}

export function readNativeChatReplyTarget(scopeKey: string): NativeChatReplyTarget | null {
  return parseHeldReply(heldReply(scopeKey))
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
  targets.delete(scopeKey)
  const savedScope = savedReplyScope(scopeKey)
  if (savedScope) {
    // At once, so another window's returning send already sees it.
    updateNativeChatComposerDraft(savedScope, { text: JSON.stringify(target) }, 'immediate')
  } else {
    targets.set(scopeKey, owner && !target.owner ? { ...target, owner } : target)
  }
  if (owner) {
    custodyOwners.set(scopeKey, owner)
  }
  // Only chats' replies count toward the cap: an editor's reply never pushes out a chat's.
  const durable = [...targets.keys()].filter((key) => !ephemeral.has(key))
  const evicted = durable.slice(0, Math.max(0, durable.length - NATIVE_CHAT_REPLY_TARGETS_MAX))
  for (const key of evicted) {
    targets.delete(key)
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
  // A reply in the slot was picked since, perhaps in another window.
  if (takenAt !== undefined && (current || nativeChatReplyCustody(scopeKey) !== takenAt)) {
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
  for (const key of removed) {
    notify(key)
  }
}

/** An editor-only scope closed: its reply and all bookkeeping go; nothing can be sent from it any more. */
export function releaseNativeChatReplyScope(scopeKey: string): void {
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
  const current = readNativeChatReplyTarget(scopeKey)
  if (!current || (id !== undefined && current.id !== id)) {
    return false
  }
  cancelled.delete(scopeKey)
  targets.delete(scopeKey)
  const savedScope = savedReplyScope(scopeKey)
  if (savedScope) {
    // One from an earlier run was never picked here; removing its workspace must still decide it.
    const owner = resolveNativeChatComposerDraftOwner(scopeKey)
    custody.set(scopeKey, nativeChatReplyCustody(scopeKey))
    if (owner) {
      custodyOwners.set(scopeKey, owner)
    }
    writeNativeChatDraftCache(savedScope, '')
  }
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
  const savedScope = savedReplyScope(scopeKey)
  const stopSaved = savedScope && subscribeToNativeChatComposerDraft(savedScope, listener)
  return () => {
    if (stopSaved) {
      stopSaved()
    }
    set.delete(listener)
    if (set.size === 0) {
      listeners.delete(scopeKey)
    }
  }
}

export function useNativeChatReplyTarget(scopeKey: string): NativeChatReplyTarget | null {
  const held = useSyncExternalStore(
    (listener) => subscribeToNativeChatReplyTarget(scopeKey, listener),
    () => heldReply(scopeKey)
  )
  return useMemo(() => parseHeldReply(held), [held])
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
  targets.clear()
  custody.clear()
  custodyOwners.clear()
  ephemeral.clear()
  cancelled.clear()
  listeners.clear()
}
