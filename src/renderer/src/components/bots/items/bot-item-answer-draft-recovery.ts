import type { BotRef } from '@/lib/bot-hosts'
import {
  botItemHeldAnswer,
  botItemHeldAnswersComment,
  readBotItemHeldAnswers
} from '../../../../../shared/bots/bot-item-held-answers'
import type { BotItemPendingComment } from '../../../../../shared/bots/bot-item-pending-comments'
import type { BotItemQuestionPairing } from '../../../../../shared/bots/bot-item-question-answers'
import { subscribeToNativeChatComposerDraft } from '../../native-chat/drafts/native-chat-composer-draft-store'
import { readNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import { botItemClearDeliveredAnswers, botItemHeldAnswersScope } from './bot-item-held-answers'
import {
  botItemClearDeliveredOtherDrafts,
  botItemOtherDraftEdit,
  botItemOtherDraftsScope,
  readBotItemOtherDrafts
} from './bot-item-other-drafts'

/** Only the original ask can identify the questions behind a prior owner's picks and Other… text. */
export function botItemAnswerDraftRecovery(
  owner: BotRef,
  uid: string,
  boxScope: string,
  questions: BotItemQuestionPairing['questions']
) {
  const asks = [...questions].toReversed().map(([askId, ask]) => ({
    askId,
    ask,
    heldScope: botItemHeldAnswersScope(owner, uid, askId),
    otherScope: botItemOtherDraftsScope(owner, uid, askId)
  }))
  return {
    subscribe: (listener: () => void) => {
      const stops = asks.flatMap(({ heldScope, otherScope }) => [
        subscribeToNativeChatComposerDraft(heldScope, listener),
        subscribeToNativeChatComposerDraft(otherScope, listener)
      ])
      return () => stops.forEach((stop) => stop())
    },
    // The recovered post includes its held picks. Other… words may have been edited since.
    retirePending: ({ intent }: BotItemPendingComment) => {
      if (intent && intent.shape.decisions.length > 1) {
        botItemClearDeliveredAnswers(
          botItemHeldAnswersScope(owner, uid, intent.askId),
          intent,
          boxScope
        )
      }
    },
    first: (pending: readonly BotItemPendingComment[]) => {
      for (const { askId, ask, heldScope, otherScope } of asks) {
        const heldText = readNativeChatDraftCache(heldScope)
        const otherText = readNativeChatDraftCache(otherScope)
        if (!heldText && !otherText) {
          continue
        }
        const { shape } = ask
        const held = readBotItemHeldAnswers(shape, heldText)
        const other = readBotItemOtherDrafts(shape, otherText)
        const picked = shape.decisions.map((decision, at) => {
          const answered = ask.answers[at] && (shape.decisions.length === 1 || !ask.byOrder[at])
          const queued = pending.some(
            ({ intent }) =>
              intent?.askId === askId &&
              intent.shape.decisions.some(
                (line, index) => line.question === decision.question && intent.answers[index]
              )
          )
          if (answered || queued) {
            return null
          }
          const pick = held[at]
          const words = other[at] ?? ''
          const edit = pick ? botItemOtherDraftEdit(decision, pick, words) : words.trim()
          return edit ? botItemHeldAnswer(edit) : (pick ?? null)
        })
        if (!picked.some(Boolean)) {
          continue
        }
        const { text, paths, skills, answers } = botItemHeldAnswersComment(shape, picked)
        return {
          answer: { words: text, images: paths, skills },
          retire: () => {
            if (heldText && readNativeChatDraftCache(heldScope) === heldText) {
              const original = picked.map((line, at) => line && (held[at]?.words ?? null))
              botItemClearDeliveredAnswers(heldScope, { askId, shape, answers: original }, boxScope)
            }
            if (otherText && readNativeChatDraftCache(otherScope) === otherText) {
              botItemClearDeliveredOtherDrafts(otherScope, { askId, shape, answers })
            }
          }
        }
      }
      return undefined
    }
  }
}
