// An item's comment box draft, kept in chat's draft store so it outlives the box.
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { moveNativeChatComposerDraft } from '../../native-chat/drafts/native-chat-composer-draft-move'
import { botItemEventAssignee } from '../../../../../shared/bots/bot-item-schema'
import {
  botItemAssignee,
  type BotItem,
  type BotItemEvent
} from '../../../../../shared/bots/bot-items'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '../../native-chat/drafts/native-chat-composer-draft-store'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../../native-chat/drafts/native-chat-draft-views'
import {
  botItemReplyTargetKey,
  putBackBotItemReplyTarget,
  type BotItemReplyTargetStore
} from '../../../../../shared/bots/bot-item-reply-target'

export function botItemCommentDraftScope(bot: BotRef, uid: string): string {
  return `bot-item-comment:${botRefKey(bot)}:${uid}`
}

/** What each box's draft replies to, in the same draft store beside it, so a restart keeps both. */
export const botItemReplyTargetDrafts: BotItemReplyTargetStore = {
  read: readNativeChatDraftCache,
  write: (key, value) => writeNativeChatDraftCache(key, value),
  subscribe: subscribeToNativeChatComposerDraft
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

/** Only a fresh read of this exact item at the destination can offer the former bot's draft. */
export function botItemDraftRecovery(
  bot: BotRef,
  uid: string,
  item: BotItem,
  events: readonly BotItemEvent[],
  previous?: BotRef
) {
  if (item.uid !== uid || item.owner.botId !== bot.id) {
    return null
  }
  if (previous && (previous.hostId !== bot.hostId || previous.id === bot.id)) {
    return null
  }
  const destination = botItemCommentDraftScope(bot, uid)
  const sources = new Set<string>()
  let assignee = botItemAssignee(item)
  // Walk events once in reverse, even if an item returned to a former bot.
  for (let i = events.length - 1; i >= 0; i--) {
    const change = events[i]
    if (change.kind !== 'reassigned') {
      continue
    }
    const before = botItemEventAssignee(change.data.from)
    const after = botItemEventAssignee(change.data.to)
    const matches =
      assignee.kind === 'owner'
        ? after?.kind === 'owner'
        : after?.kind === 'bot' && after.botId === assignee.botId
    if (!matches || !before || (before.kind === 'bot' && !before.botId)) {
      break
    }
    assignee = before
    if (before.kind === 'bot' && before.botId !== bot.id) {
      sources.add(botItemCommentDraftScope({ hostId: bot.hostId, id: before.botId }, uid))
    }
  }
  if (previous) {
    sources.add(botItemCommentDraftScope(previous, uid))
  }
  if (!sources.size) {
    return null
  }
  const candidates = [...sources]
  const hasDraft = (key: string) => {
    const draft = readNativeChatComposerDraft(key)
    return draft.text !== '' || draft.images.length > 0
  }
  const recoverable = () => !hasDraft(destination) && candidates.find(hasDraft)
  return {
    available: () => Boolean(recoverable()),
    subscribe: (listener: () => void) => {
      const stops = [destination, ...candidates].map((key) =>
        subscribeToNativeChatComposerDraft(key, listener)
      )
      return () => stops.forEach((stop) => stop())
    },
    recover: () => {
      const source = recoverable()
      if (!source) {
        return
      }
      // Recovered words must never answer a new question on the item.
      putBackBotItemReplyTarget(botItemReplyTargetDrafts, destination)
      moveNativeChatComposerDraft(source, destination)
      writeNativeChatDraftCache(botItemReplyTargetKey(source), '')
    }
  }
}
