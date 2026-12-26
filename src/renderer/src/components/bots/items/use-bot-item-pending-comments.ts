// The desktop's pending comments on an item: sent through the bot's host, a failure as a toast.
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { botSharePersonName } from '../../../../../shared/bots/chats/bot-home-of'
import {
  BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import type { BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import {
  botItemPendingCommentText,
  createBotItemPendingCommentsHook,
  type BotItemPendingComments
} from '../../../../../shared/bots/items/bot-item-pending-comments'
import { botItemRefusedReplyText } from '../../../../../shared/bots/items/bot-item-refused-reply'
import { nativeChatTextAttachmentParts } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { formatNativeChatFileReference } from '../../../../../shared/native-chat/input/composer/agent-image-paste'
import { useTranslate } from '@/i18n/use-translate'
import { botErrorMessage } from '../core/bot-presentation'
import { botHostTakes } from '../hosts/bot-host-capability'
import { commentOnBotItem } from './use-bot-items'
import { botItemCommentDraftScope, returnBotItemCommentDraft } from './bot-item-comment-draft'
import {
  captureNativeChatStagedInput,
  hasNativeChatStagedFiles,
  hasRestoredNativeChatDraftPaths
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { readNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import { botItemClearDeliveredAnswers, botItemHeldAnswersScope } from './bot-item-held-answers'
import { botItemClearDeliveredLineDrafts, botItemOtherDraftsScope } from './bot-item-other-drafts'
import {
  botItemClearDeliveredSkippedLines,
  botItemSkippedLinesScope
} from './use-bot-item-skipped-lines'
import { isBotItemViewOpen, rereadBotItemView } from './use-bot-item-view'
import {
  rememberTakenAnswer,
  rereadLiveItem
} from '../../native-chat/bot-items/bot-item-live-cache'

const NO_EVENTS: readonly BotItemEvent[] = []

const usePendingComments = createBotItemPendingCommentsHook({ useEffect, useSyncExternalStore })

function extractRewrittenTextPaths(
  originalText: string,
  preparedText: string
): Record<string, string> | undefined {
  if (originalText === preparedText) {
    return undefined
  }
  const origParts = nativeChatTextAttachmentParts(originalText, true, () => true).filter(
    (part): part is { text: string; path: string } => Boolean(part.path)
  )
  const prepParts = nativeChatTextAttachmentParts(preparedText, true, () => true).filter(
    (part): part is { text: string; path: string } => Boolean(part.path)
  )
  if (origParts.length !== prepParts.length) {
    return undefined
  }
  const rewritten: Record<string, string> = {}
  let count = 0
  for (let i = 0; i < origParts.length; i += 1) {
    const orig = origParts[i]!.path
    const prep = prepParts[i]!.path
    if (orig !== prep) {
      rewritten[orig] = prep
      count += 1
    }
  }
  return count > 0 ? rewritten : undefined
}

function applyRewrittenTextPaths(
  text: string,
  rewritten?: Readonly<Record<string, string>>
): string {
  if (!text || !rewritten) {
    return text
  }
  return nativeChatTextAttachmentParts(text, true, (path) => Object.hasOwn(rewritten, path))
    .map((part) => (part.path ? formatNativeChatFileReference(rewritten[part.path]!) : part.text))
    .join('')
}

export type BotItemPendingCommentAttachSession = {
  sessionId: string
  runtimeEnvironmentId: string | null
  worktreeId?: string | null
}

export function useBotItemPendingComments(
  bot: BotRef & Partial<Pick<Bot, 'shareViewer'>>,
  uid: string,
  /** The item's Activity as read; null for a sender that reads none, such as a chat row. */
  events: readonly BotItemEvent[] | null,
  attachSession?: BotItemPendingCommentAttachSession | null
): BotItemPendingComments {
  const t = useTranslate()
  const scopeKey = botItemCommentDraftScope(bot, uid)
  const { shareViewer } = bot
  const person = shareViewer
    ? {
        accountId: shareViewer.accountId,
        name: botSharePersonName({ shareViewer }, shareViewer.accountId)
      }
    : undefined
  return usePendingComments(`${botRefKey(bot)}\0${uid}`, events ?? NO_EVENTS, {
    prepareAttachments: (entry) => {
      if (
        !attachSession?.runtimeEnvironmentId ||
        (!hasNativeChatStagedFiles(scopeKey) && !hasRestoredNativeChatDraftPaths(scopeKey))
      ) {
        return null
      }
      const text = botItemPendingCommentText(entry)
      const attachments = entry.paths.map((path) => ({ path }))
      const stagedInput = captureNativeChatStagedInput(scopeKey, { text, attachments })
      const session = {
        sessionId: attachSession.sessionId,
        runtimeEnvironmentId: attachSession.runtimeEnvironmentId,
        ...(attachSession.worktreeId ? { worktreeId: attachSession.worktreeId } : {})
      }
      return {
        prepare: async (controls) => {
          const prepared = await stagedInput.prepare({ text, attachments }, session, controls)
          const rewrittenTextPaths = extractRewrittenTextPaths(text, prepared.text)
          return {
            text: prepared.text,
            paths: prepared.attachments?.map((attachment) => attachment.path) ?? [],
            ...(rewrittenTextPaths ? { rewrittenTextPaths } : {})
          }
        },
        release: () => stagedInput.release()
      }
    },
    post: (entry) =>
      commentOnBotItem(
        bot,
        uid,
        botItemPendingCommentText(entry),
        entry.paths,
        entry.requestId ?? undefined,
        entry.questionId ?? undefined,
        entry.plain,
        entry.skills,
        entry.skipped
      ),
    showsTaken: () => events !== null || isBotItemViewOpen(bot, uid),
    failed: (error, replaced) =>
      toast.error(
        replaced
          ? t('bots.items.ask.replaced', 'The agent asked a new question. Read it, then reply.')
          : botErrorMessage(error)
      ),
    // An ask of several keeps its picks held for its card's recovery row; only the words they don't
    // keep go back to the box.
    returnText: (text, { intent, rewrittenTextPaths }) => {
      const held = intent
        ? readNativeChatDraftCache(botItemHeldAnswersScope(bot, uid, intent.askId))
        : ''
      const refused = botItemRefusedReplyText(intent, text, held)
      returnBotItemCommentDraft(bot, uid, applyRewrittenTextPaths(refused, rewrittenTextPaths))
    },
    // The host has a question the item's view hasn't read: the view open now (maybe not the one this
    // was sent from, after Back and the item again) reads it, so its box stops naming the old one.
    // A chat row answering it reads the item again too.
    refresh: () => {
      rereadBotItemView(bot, uid)
      rereadLiveItem(bot, uid)
    },
    // Its answers leave the ask's held picks, skipped lines and drafts: the host has them.
    delivered: (entry) => {
      const { intent, skipped } = entry
      if (!intent) {
        return
      }
      // Rows of an ask with several questions name no single answer.
      if (!entry.mayHaveArrived && intent.shape.decisions.length === 1) {
        rememberTakenAnswer(bot, uid, intent.askId, botItemPendingCommentText(entry))
      }
      if (intent.shape.decisions.length > 1) {
        botItemClearDeliveredAnswers(
          botItemHeldAnswersScope(bot, uid, intent.askId),
          intent,
          scopeKey
        )
        botItemClearDeliveredSkippedLines(
          botItemSkippedLinesScope(bot, uid, intent.askId),
          intent,
          skipped
        )
      }
      botItemClearDeliveredLineDrafts(botItemOtherDraftsScope(bot, uid, intent.askId), intent)
    },
    requestIds: botHostTakes(bot, BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY),
    questionIds: botHostTakes(bot, BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY),
    plain: botHostTakes(bot, BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY),
    skills: botHostTakes(bot, BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY),
    skipped: botHostTakes(bot, BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY),
    ...(person ? { person } : {})
  })
}
