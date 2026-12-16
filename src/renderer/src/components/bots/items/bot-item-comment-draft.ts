// An item's comment box draft, kept in chat's draft store so it outlives the box.
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { moveNativeChatComposerDraft } from '../../native-chat/drafts/native-chat-composer-draft-move'
import { subscribeToNativeChatComposerDraftSave } from '../../native-chat/drafts/native-chat-composer-draft-persistence'
import { moveNativeChatStagedFiles } from '../../native-chat/drafts/native-chat-draft-attachment-staging'
import {
  botItemPendingCommentKeys,
  botItemPendingCommentRecovery,
  botItemPendingCommentText,
  subscribeToBotItemPendingCommentKeys,
  type BotItemPendingComment
} from '../../../../../shared/bots/bot-item-pending-comments'
import {
  botItemClearDeliveredAnswers,
  botItemHeldAnswersScope,
  returnBotItemHeldAnswer
} from './bot-item-held-answers'
import { botItemClearDeliveredOtherDrafts, botItemOtherDraftsScope } from './bot-item-other-drafts'
import { botItemAnswerDraftRecovery } from './bot-item-answer-draft-recovery'
import type { BotItemHeldAnswer } from '../../../../../shared/bots/bot-item-held-answers'
import { botItemQuestionPairing } from '../../../../../shared/bots/bot-item-question-answers'
import { botItemEventAssignee } from '../../../../../shared/bots/bot-item-schema'
import {
  BOT_ITEM_LIMITS,
  botItemAssignee,
  type BotItem,
  type BotItemEvent
} from '../../../../../shared/bots/bot-items'
import {
  nativeChatComposerDraftScopes,
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft,
  subscribeToNativeChatComposerDraftScopes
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

export function botItemPendingCommentsKey(bot: BotRef, uid: string): string {
  return `${botRefKey(bot)}\0${uid}`
}

/** Clear only answers still held as sent, under the bot that posted them. */
export function botItemCommentDelivered(
  bot: BotRef,
  uid: string,
  { intent }: BotItemPendingComment
): void {
  if (!intent) {
    return
  }
  if (intent.shape.decisions.length > 1) {
    botItemClearDeliveredAnswers(
      botItemHeldAnswersScope(bot, uid, intent.askId),
      intent,
      botItemCommentDraftScope(bot, uid)
    )
  }
  botItemClearDeliveredOtherDrafts(botItemOtherDraftsScope(bot, uid, intent.askId), intent)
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

function hasDraft(scope: string): boolean {
  const draft = readNativeChatComposerDraft(scope)
  return draft.text !== '' || draft.images.length > 0
}

function restoreAnswer(scope: string, answer: BotItemHeldAnswer, retire: () => void): void {
  const saved = returnBotItemHeldAnswer(scope, answer)
  if (!hasDraft(scope)) {
    return
  }
  if (saved) {
    retire()
    return
  }
  // A full journal can leave the draft live until storage commits or the box sends and clears it.
  const stopSave = subscribeToNativeChatComposerDraftSave(scope, finish)
  const stopDraft = subscribeToNativeChatComposerDraft(scope, () => {
    if (!hasDraft(scope)) {
      finish()
    }
  })
  function finish(): void {
    stopSave()
    stopDraft()
    retire()
  }
}

// Local keys warrant an older read, but only the assignment history can verify a former owner.
function unverifiedOwnerKeys(
  bot: BotRef,
  uid: string,
  sources: ReadonlySet<string>,
  events: readonly BotItemEvent[]
) {
  const host = `${bot.hostId}\0`
  const seen = new Set(events.map((event) => event.id))
  const matches = (key: string, prefix: string, suffix: string, askId?: string) => {
    if (!key.startsWith(prefix) || !key.endsWith(suffix)) {
      return false
    }
    const id = key.slice(prefix.length, -suffix.length)
    return id !== bot.id && (!sources.has(id) || (askId !== undefined && !seen.has(askId)))
  }
  const draft = (scope: string) => {
    if (!scope.startsWith('bot-item-')) {
      return false
    }
    const askId = scope.slice(scope.lastIndexOf(':') + 1)
    const suffix = `:${uid}:${askId}`
    return (
      matches(scope, `bot-item-comment:${host}`, `:${uid}`) ||
      matches(scope, `bot-item-answers:${host}`, suffix, askId) ||
      matches(scope, `bot-item-other:${host}`, suffix, askId)
    )
  }
  const pending = (key: string) => matches(key, host, `\0${uid}`)
  return {
    present: () => {
      for (const scope of nativeChatComposerDraftScopes()) {
        if (draft(scope) && hasDraft(scope)) {
          return true
        }
      }
      for (const key of botItemPendingCommentKeys()) {
        if (pending(key)) {
          return true
        }
      }
      return false
    },
    subscribe: (listener: () => void) => {
      const stopDrafts = subscribeToNativeChatComposerDraftScopes((scope) => {
        if (draft(scope)) {
          listener()
        }
      })
      const stopPending = subscribeToBotItemPendingCommentKeys((key) => {
        if (pending(key)) {
          listener()
        }
      })
      return () => {
        stopDrafts()
        stopPending()
      }
    }
  }
}

const RECOVERY_EVENT_LIMIT = 5 * BOT_ITEM_LIMITS.eventsPage

/** Only a fresh read of this exact item at the destination can offer the former bot's draft. */
export function botItemDraftRecovery(
  bot: BotRef,
  uid: string,
  item: BotItem,
  { events, hasEarlier }: { events: readonly BotItemEvent[]; hasEarlier: boolean },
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
  const canPage = hasEarlier && events.length < RECOVERY_EVENT_LIMIT
  let canFindOwner = canPage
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
      canFindOwner = false
      break
    }
    assignee = before
    if (before.kind === 'bot' && before.botId !== bot.id) {
      sources.add(before.botId)
    }
  }
  if (previous) {
    sources.add(previous.id)
  }
  if (!sources.size && !canFindOwner) {
    return null
  }
  const unverified = canFindOwner ? unverifiedOwnerKeys(bot, uid, sources, events) : null
  const { questions } = botItemQuestionPairing(item, sources.size ? events : [])
  const candidates = [...sources].map((id) => {
    const owner = { hostId: bot.hostId, id }
    const scope = botItemCommentDraftScope(owner, uid)
    const pending = botItemPendingCommentRecovery(
      botItemPendingCommentsKey(owner, uid),
      events,
      hasEarlier,
      (entry) => botItemCommentDelivered(owner, uid, entry)
    )
    const answers = botItemAnswerDraftRecovery(owner, uid, scope, questions)
    return { scope, pending, answers }
  })
  const recoverable = () => {
    if (hasDraft(destination)) {
      return undefined
    }
    for (const source of candidates) {
      if (hasDraft(source.scope)) {
        return source
      }
      const entry = source.pending.firstFailure()
      if (entry && entry !== 'earlier') {
        return source
      }
      const draft = source.answers.first(source.pending.entries())
      if (draft) {
        return { ...source, draft }
      }
      if (entry === 'earlier' && canPage) {
        return entry
      }
    }
    return unverified?.present() ? 'earlier' : undefined
  }
  return {
    /** Null while another page could verify a previous owner or the original send. */
    available: (): boolean | null => {
      const source = recoverable()
      return source === 'earlier' ? null : Boolean(source)
    },
    subscribe: (listener: () => void) => {
      const stops = [subscribeToNativeChatComposerDraft(destination, listener)]
      if (unverified) {
        stops.push(unverified.subscribe(listener))
      }
      for (const { scope, pending, answers } of candidates) {
        stops.push(
          subscribeToNativeChatComposerDraft(scope, listener),
          pending.subscribe(listener),
          answers.subscribe(listener)
        )
      }
      return () => stops.forEach((stop) => stop())
    },
    recover: () => {
      const source = recoverable()
      if (!source || source === 'earlier') {
        return
      }
      const { scope, pending } = source
      // Recovered words must never answer a new question on the item.
      putBackBotItemReplyTarget(botItemReplyTargetDrafts, destination)
      if (hasDraft(scope)) {
        moveNativeChatComposerDraft(scope, destination)
        writeNativeChatDraftCache(botItemReplyTargetKey(scope), '')
        return
      }
      if ('draft' in source) {
        moveNativeChatStagedFiles(scope, destination)
        restoreAnswer(destination, source.draft.answer, source.draft.retire)
        return
      }
      pending.recover((entry, retire) => {
        // Retain staged files in the destination before releasing the failed upload's lease.
        if (entry.uploadState === 'failed') {
          moveNativeChatStagedFiles(scope, destination)
        }
        const answer = {
          words: botItemPendingCommentText(entry),
          images: entry.paths,
          skills: entry.skills ?? []
        }
        restoreAnswer(destination, answer, () => {
          source.answers.retirePending(entry)
          retire()
        })
      })
    }
  }
}
