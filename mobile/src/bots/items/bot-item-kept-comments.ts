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

const kept = new Map<string, readonly BotItemPendingComment[]>()

keepBotItemPendingComments((itemKey, entries) => {
  const draftKey = botItemCommentDraftKey(itemKey)
  // One the computer answered is its own from then on.
  const waiting = entries.filter(({ eventId }) => eventId === null)
  // One that changed is saved anew, so a restart matches it as this run does.
  const old = kept.get(itemKey)?.filter((entry) => !waiting.includes(entry)) ?? []
  old.forEach(({ event }) => settleMobileNativeChatInFlightSend(event.id))
  if (waiting.length > 0) {
    kept.set(itemKey, waiting)
  } else {
    kept.delete(itemKey)
  }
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
    const returned = claimMobileNativeChatInFlightSends((scope) => scope === draftKey)
    if (returned.length > 0) {
      returnBotItemPendingComments(
        itemKey,
        returned.flatMap(({ itemComment }) => keptCommentSchema.safeParse(itemComment).data ?? [])
      )
    }
  }, [itemKey, saved])
}
