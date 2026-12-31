// The phone's pending comments on an item (the desktop's store, shared): each goes to the bot's host
// with its photos, and a request id where the host dedupes by one; a failure says why in a toast.
import { useEffect, useSyncExternalStore } from 'react'
import {
  BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import {
  BotItemCommentMayHaveArrived,
  botItemPendingCommentText,
  canRetryBotItemPendingComment,
  createBotItemPendingCommentsHook,
  type BotItemPendingComments
} from '#shared/bots/items/bot-item-pending-comments'
import type { Bot } from '#shared/bot-types'
import { botSharePersonName } from '#shared/bots/chats/bot-home-of'
import type { BotItemEvent } from '#shared/bots/items/bot-items'
import { rereadBotItemViews } from '#shared/bots/items/bot-item-view-rereads'
import { errorMessage } from '#shared/errors/error-message'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { useKeptBotItemComments } from './bot-item-kept-comments'
import { commentOnBotItem } from './bot-item-operations'
import { botItemWriteFailure } from './use-bot-item-moves'
import { phoneBotItemReturnText } from './phone-bot-item-refused-reply'
import { failToast } from '../../components/feedback/fail-toast'

const usePendingComments = createBotItemPendingCommentsHook({ useEffect, useSyncExternalStore })

/** A failed answer is back on its card as well as in the Activity, so the card's next send settles both:
 *  the same words are its Retry (true), others take its place. */
export function resendFailedBotItemAnswer(
  pending: BotItemPendingComments,
  askId: string,
  text: string
): boolean {
  const failed = pending.shown.filter((entry) => entry.failed && entry.origin === askId)
  const same = failed.find(
    (entry) => canRetryBotItemPendingComment(entry) && botItemPendingCommentText(entry) === text
  )
  for (const entry of failed) {
    if (entry !== same) {
      pending.discard(entry.event.id)
    }
  }
  if (same) {
    pending.retry(same.event.id)
  }
  return same !== undefined
}

export function usePhoneBotItemPendingComments({
  client,
  key,
  uid,
  events,
  reading,
  hostName,
  showToast,
  draftKey,
  shareViewer
}: {
  client: RpcClient | null
  /** One item on one host. */
  key: string
  uid: string
  events: readonly BotItemEvent[]
  /** The item's first read is still out. */
  reading: boolean
  hostName: string
  showToast: (message: string) => void
  /** The item's comment box draft, which a refused reply's words go back to. */
  draftKey: string
  shareViewer?: Bot['shareViewer']
}) {
  const t = useMobileTranslation()
  useKeptBotItemComments(key)
  const requestIds = useRouteCapability(BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY)
  const skills = useRouteCapability(BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY)
  const questionIds = useRouteCapability(BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY)
  const plain = useRouteCapability(BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY)
  const skipped = useRouteCapability(BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY)
  const person = shareViewer
    ? {
        accountId: shareViewer.accountId,
        name: botSharePersonName({ shareViewer }, shareViewer.accountId)
      }
    : undefined
  const pending = usePendingComments(key, events, {
    post: async (entry) => {
      const outcome = client
        ? await commentOnBotItem(client, uid, botItemPendingCommentText(entry), {
            images: entry.paths,
            requestId: entry.requestId ?? undefined,
            skills: entry.skills,
            questionId: entry.questionId ?? undefined,
            plain: entry.plain,
            skipped: entry.skipped
          })
        : ({ kind: 'not-sent' } as const)
      if (outcome.kind !== 'done') {
        const message = botItemWriteFailure(outcome, hostName, t)
        // The host's code goes along: a reply to a question since replaced is dropped, not retried.
        throw outcome.kind === 'unknown'
          ? new BotItemCommentMayHaveArrived(message)
          : Object.assign(
              new Error(message),
              outcome.kind === 'refused' ? { code: outcome.code } : {}
            )
      }
      return outcome.result
    },
    failed: (error, replaced) =>
      failToast(
        showToast,
        replaced
          ? t('bots.items.ask.replaced', 'The agent asked a new question. Read it, then reply.')
          : errorMessage(error)
      ),
    returnText: phoneBotItemReturnText(key, draftKey),
    // The host has a question the page hasn't read: the page open now (maybe not the one this was
    // sent from, after Back and the item again) reads it, so its box stops naming the old one.
    refresh: () => rereadBotItemViews(key),
    requestIds,
    questionIds,
    plain,
    skills,
    skipped,
    ...(person ? { person } : {})
  })
  // Only that read tells whether the computer has one an earlier run of the app sent.
  return reading
    ? {
        ...pending,
        shown: pending.shown.map((entry) => (entry.returned ? { ...entry, failed: false } : entry))
      }
    : pending
}
