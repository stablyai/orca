// The desktop's pending comments on an item: sent through the bot's host, a failure as a toast.
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../../shared/bot-types'
import { botSharePersonName } from '../../../../../../shared/bots/chats/bot-home-of'
import {
  BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY
} from '../../../../../../shared/bot-runtime-capabilities'
import type { BotItemEvent } from '../../../../../../shared/bots/items/bot-items'
import {
  botItemPendingCommentText,
  createBotItemPendingCommentsHook,
  type BotItemPendingComments
} from '../../../../../../shared/bots/items/bot-item-pending-comments'
import { botItemRefusedReplyText } from '../../../../../../shared/bots/items/bot-item-refused-reply'
import { knownChatAttachmentParts } from '../../../../../../shared/native-chat/attachments/chat-attachment-tokens'
import { useTranslate } from '@/i18n/use-translate'
import { botErrorMessage } from '../../core/bot-presentation'
import { botHostTakes } from '../../hosts/bot-host-capability'
import { commentOnBotItem } from '../list/use-bot-items'
import { botItemCommentDraftScope, returnBotItemCommentDraft } from './bot-item-comment-draft'
import {
  captureNativeChatStagedInput,
  getNativeChatStagedFilePaths,
  hasNativeChatStagedFiles,
  hasRestoredNativeChatDraftPaths
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { rewriteUploadedStagedInput } from '@/store/native-chat/drafts/native-chat-staged-upload-failure'
import { readNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import {
  botItemClearDeliveredAnswers,
  botItemHeldAnswersScope
} from '../questions/bot-item-held-answers'
import {
  botItemClearDeliveredLineDrafts,
  botItemOtherDraftsScope
} from '../questions/bot-item-other-drafts'
import {
  botItemClearDeliveredSkippedLines,
  botItemSkippedLinesScope
} from '../questions/use-bot-item-skipped-lines'
import { rereadBotItemView } from '../use-bot-item-view'

const usePendingComments = createBotItemPendingCommentsHook({ useEffect, useSyncExternalStore })

export type BotItemPendingCommentAttachSession = {
  sessionId: string
  runtimeEnvironmentId: string | null
  worktreeId?: string | null
}

export function useBotItemPendingComments(
  bot: BotRef & Partial<Pick<Bot, 'shareViewer'>>,
  uid: string,
  events: readonly BotItemEvent[],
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
  return usePendingComments(`${botRefKey(bot)}\0${uid}`, events, {
    prepareAttachments: (entry) => {
      if (
        !attachSession?.runtimeEnvironmentId ||
        (!hasNativeChatStagedFiles(scopeKey) && !hasRestoredNativeChatDraftPaths(scopeKey))
      ) {
        return null
      }
      const text = botItemPendingCommentText(entry)
      const attachments = entry.paths.map((path) => ({ path }))
      const known = new Set([...getNativeChatStagedFilePaths(scopeKey), ...entry.paths])
      const textPaths = knownChatAttachmentParts(text, known).flatMap(({ path }) => path ?? [])
      const stagedInput = captureNativeChatStagedInput(scopeKey, { text, attachments })
      const session = {
        sessionId: attachSession.sessionId,
        runtimeEnvironmentId: attachSession.runtimeEnvironmentId,
        ...(attachSession.worktreeId ? { worktreeId: attachSession.worktreeId } : {})
      }
      return {
        prepare: async (controls) => {
          // The text's files ride along as attachments so each one's uploaded path comes back.
          const prepared = await stagedInput.prepare(
            { text, attachments: [...attachments, ...textPaths.map((path) => ({ path }))] },
            session,
            controls
          )
          const uploaded = prepared.attachments.map(({ path }) => path)
          const rewritten = textPaths.flatMap((path, index) => {
            const hostPath = uploaded[attachments.length + index]
            return hostPath && hostPath !== path ? [[path, hostPath] as const] : []
          })
          return {
            text: prepared.text,
            paths: uploaded.slice(0, attachments.length),
            ...(rewritten.length ? { rewrittenTextPaths: Object.fromEntries(rewritten) } : {})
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
      const uploaded = new Map(Object.entries(rewrittenTextPaths ?? {}))
      returnBotItemCommentDraft(
        bot,
        uid,
        rewriteUploadedStagedInput({ text: refused }, uploaded).text
      )
    },
    // The host has a question the item's view hasn't read: the view open now (maybe not the one this
    // was sent from, after Back and the item again) reads it, so its box stops naming the old one.
    refresh: () => rereadBotItemView(bot, uid),
    // Its answers leave the ask's held picks, skipped lines and drafts: the host has them.
    delivered: ({ intent, skipped }) => {
      if (!intent) {
        return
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
