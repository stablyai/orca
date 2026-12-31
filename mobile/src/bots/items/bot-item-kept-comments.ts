// A sent comment is kept on the phone, with its item's draft, until the computer has it: closing the app
// while it goes, or after a refusal, brings it back as not sent.
import { useEffect } from 'react'
import * as z from 'zod'
import {
  keepBotItemPendingComments,
  returnBotItemPendingComments,
  type BotItemPendingComment
} from '#shared/bots/items/bot-item-pending-comments'
import { BotItemEventSchema } from '#shared/bots/items/bot-item-schema'
import {
  claimMobileNativeChatInFlightSends,
  registerSavedMobileNativeChatInFlightSends,
  settleMobileNativeChatInFlightSend,
  useMobileNativeChatSavedInFlightVersion
} from '../../session/native-chat/composer/delivery/mobile-native-chat-in-flight-sends'
import { saveMobileNativeChatDraft } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import { botItemCommentDraftKey } from './bot-item-comment-drafts'

const keptCommentSchema: z.ZodType<BotItemPendingComment, unknown> = z.object({
  event: BotItemEventSchema,
  paths: z.array(z.string()),
  after: z.number(),
  eventId: z.null(),
  requestId: z.string().nullable(),
  questionId: z.string().nullable(),
  origin: z.string().optional(),
  plain: z.boolean(),
  skills: z.array(z.object({ name: z.string(), path: z.string() })).optional(),
  skipped: z.array(z.number()).optional(),
  failed: z.boolean()
})

const keptIds = new Map<string, ReadonlySet<string>>()

keepBotItemPendingComments((itemKey, entries) => {
  const draftKey = botItemCommentDraftKey(itemKey)
  // One the computer answered is its own from then on.
  const waiting = entries.filter(({ eventId }) => eventId === null)
  const ids = new Set(waiting.map(({ event }) => event.id))
  keptIds.get(itemKey)?.forEach((id) => {
    if (!ids.has(id)) {
      settleMobileNativeChatInFlightSend(id)
    }
  })
  keptIds.set(itemKey, ids)
  registerSavedMobileNativeChatInFlightSends(
    draftKey,
    waiting.map((entry) => ({
      id: entry.event.id,
      kind: 'structured',
      text: '',
      skills: [],
      images: entry.paths.map((path) => ({ path })),
      files: [],
      sessionId: null,
      normalizedText: '',
      baselineTailMessageId: null,
      itemComment: entry
    }))
  )
  saveMobileNativeChatDraft(draftKey, 'immediate')
})

/** Shows the item's comments an earlier run of the app could not deliver. */
export function useKeptBotItemComments(itemKey: string): void {
  const saved = useMobileNativeChatSavedInFlightVersion()
  useEffect(() => {
    const draftKey = botItemCommentDraftKey(itemKey)
    const kept = claimMobileNativeChatInFlightSends((scope) => scope === draftKey)
    if (kept.length > 0) {
      returnBotItemPendingComments(
        itemKey,
        kept.flatMap(({ itemComment }) => keptCommentSchema.safeParse(itemComment).data ?? [])
      )
    }
  }, [itemKey, saved])
}
