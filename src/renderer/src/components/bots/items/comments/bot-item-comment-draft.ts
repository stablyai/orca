// An item's comment box draft, kept in chat's draft store so it outlives the box.
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { moveNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-move'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'
import {
  botItemReplyTargetKey,
  createBotItemReplyTargetHook,
  putBackBotItemReplyTarget,
  type BotItemReplyTargetStore
} from '../../../../../../shared/bots/items/bot-item-reply-target'

export function botItemCommentDraftScope(bot: BotRef, uid: string): string {
  return `bot-item-comment:${botRefKey(bot)}:${uid}`
}

/** What each box's draft replies to, in the same draft store beside it, so a restart keeps both. */
export const botItemReplyTargetDrafts: BotItemReplyTargetStore = {
  read: readNativeChatDraftCache,
  write: (key, value) => writeNativeChatDraftCache(key, value),
  subscribe: subscribeToNativeChatComposerDraft
}

function moveBotItemCommentDraft(from: string, to: string): void {
  moveNativeChatComposerDraft(from, to)
  const { read, write } = botItemReplyTargetDrafts
  const mark = read(botItemReplyTargetKey(from))
  // Empty when another open box on the item has already moved it.
  if (mark) {
    write(botItemReplyTargetKey(to), mark)
    write(botItemReplyTargetKey(from), '')
  }
}

/** The open item's box scope; given to another bot, the item takes its unsent comment along. */
export function useBotItemCommentDraftScope(bot: BotRef, uid: string): string {
  const scope = botItemCommentDraftScope(bot, uid)
  const shown = useRef(scope)
  useLayoutEffect(() => {
    if (shown.current !== scope) {
      moveBotItemCommentDraft(shown.current, scope)
      shown.current = scope
    }
  }, [scope])
  return scope
}

export const useBotItemReplyTarget = createBotItemReplyTargetHook(
  { useCallback, useLayoutEffect, useRef, useSyncExternalStore },
  botItemReplyTargetDrafts
)

/** Words or an attachment alike start a comment draft. */
export function useBotItemCommentDraftEmpty(boxScope: string): boolean {
  const subscribe = useCallback(
    (listener: () => void) => subscribeToNativeChatComposerDraft(boxScope, listener),
    [boxScope]
  )
  return useSyncExternalStore(subscribe, () => {
    const box = readNativeChatComposerDraft(boxScope)
    return box.text.trim() === '' && box.images.length === 0
  })
}

/** Puts a dropped comment's words back in the box, unless the owner has typed or attached since. */
export function returnBotItemCommentDraft(bot: BotRef, uid: string, text: string): void {
  const scope = botItemCommentDraftScope(bot, uid)
  const draft = readNativeChatComposerDraft(scope)
  if (text.trim() && !draft.text.trim() && draft.images.length === 0) {
    putBackBotItemReplyTarget(botItemReplyTargetDrafts, scope)
    writeNativeChatDraftCache(scope, text)
  }
}
