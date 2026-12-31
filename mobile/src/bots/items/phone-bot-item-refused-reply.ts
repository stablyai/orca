import type { BotItemPendingComment } from '../../../../src/shared/bots/items/bot-item-pending-comments'
import { botItemRefusedReplyText } from '../../../../src/shared/bots/items/bot-item-refused-reply'
import {
  putBackBotItemReplyTarget,
  sessionBotItemReplyTargets
} from '../../../../src/shared/bots/items/bot-item-reply-target'
import { readMobileNativeChatDraftText } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { returnBotItemCommentDraft } from './bot-item-comment-drafts'
import { readPhoneBotItemHeldAnswers } from './use-phone-bot-item-question-steps'

/** A replaced question's reply, dropped: what its ask's held answers don't keep goes to the item's
 *  comment box (`draftKey`), a card's answers too, so none is lost. `key`: the item on its host. */
export function phoneBotItemReturnText(key: string, draftKey: string) {
  return (text: string, { intent }: BotItemPendingComment): void => {
    const held = intent ? readPhoneBotItemHeldAnswers(key, intent.askId) : ''
    returnPhoneBotItemWords(key, draftKey, botItemRefusedReplyText(intent, text, held))
  }
}

/** Puts an answer's words in the item's comment box once their question is gone. */
export function returnPhoneBotItemWords(key: string, draftKey: string, words: string): void {
  // Into an empty box, the words answer no question; after a draft, they take the draft's.
  if (words.trim() && !readMobileNativeChatDraftText(draftKey).trim()) {
    putBackBotItemReplyTarget(sessionBotItemReplyTargets, key)
  }
  returnBotItemCommentDraft(draftKey, words)
}
