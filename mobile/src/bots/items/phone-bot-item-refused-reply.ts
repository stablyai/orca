import type { BotItemPendingComment } from '../../../../src/shared/bots/items/bot-item-pending-comments'
import { readBotItemHeldAnswers } from '../../../../src/shared/bots/items/bot-item-held-answers'
import { botItemRefusedReplyText } from '../../../../src/shared/bots/items/bot-item-refused-reply'
import {
  putBackBotItemReplyTarget,
  sessionBotItemReplyTargets
} from '../../../../src/shared/bots/items/bot-item-reply-target'
import { remapSentImagePromptMarkers } from '../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import {
  addMobileNativeChatDraftImages,
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs
} from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { botItemAskPhotos } from './bot-item-ask-card-drafts'
import { botItemCommentDrafts, returnBotItemCommentDraft } from './bot-item-comment-drafts'
import { readPhoneBotItemHeldAnswers } from './use-phone-bot-item-question-steps'

/** A replaced question's reply, dropped: what its ask's held answers don't keep goes to the item's
 *  comment box (`draftKey`, its photos under `photosKey`), a card's answers too, so none is lost.
 *  `key`: the item on its host. */
export function phoneBotItemReturnText(key: string, draftKey: string, photosKey: string) {
  return (text: string, { intent, paths }: BotItemPendingComment): void => {
    const held = intent ? readPhoneBotItemHeldAnswers(key, intent.askId) : ''
    const words = botItemRefusedReplyText(intent, text, held)
    // Words that rode along number their own photos, not the comment's: they go back alone.
    const returned = intent?.rideAlongText === undefined ? paths : []
    const keptImages = new Set(
      intent
        ? readBotItemHeldAnswers(intent.shape, held).flatMap((answer) => answer?.images ?? [])
        : []
    )
    const picked = intent ? botItemAskPhotos(key, intent.askId) : []
    let count = readMobileNativeChatDraftInputs(photosKey).images.length
    const positions = returned.map((path) => (keptImages.has(path) ? null : (count += 1)))
    const images = returned
      .filter((path) => !keptImages.has(path))
      .map((path) => ({
        path,
        previewUri: picked.find((image) => image.path === path)?.previewUri ?? ''
      }))
    // Into an empty box, the words answer no question; after a draft, they take the draft's.
    if ((words.trim() || images.length > 0) && !botItemCommentDrafts.get(draftKey)?.trim()) {
      putBackBotItemReplyTarget(sessionBotItemReplyTargets, key)
    }
    if (images.length > 0) {
      addMobileNativeChatDraftImages(mobileNativeChatDraftDestination(photosKey), images)
    }
    returnBotItemCommentDraft(draftKey, remapSentImagePromptMarkers(words, positions))
  }
}
