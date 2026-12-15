import type { RefObject } from 'react'
import { SkillRefLimitError } from '../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { sentBotItemCommentSkills } from '../../../../src/shared/bots/bot-item-comment-skills'
import type { BotItemHeldAnswersLimit } from '../../../../src/shared/bots/bot-item-held-answers'
import type { BotItemCommentSkill } from '../../../../src/shared/bots/bot-items'
import { MAX_SKILL_REFS } from '../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import type { Translate } from '../../i18n/mobile-i18n'
import { triggerSelection } from '../../platform/haptics/haptics'
import {
  resolveMobileNativeChatLiveSendText,
  type MobileNativeChatComposerFieldHandle
} from '../../session/native-chat/composer/field/mobile-native-chat-composer-field-skill'
import { botItemHeldAnswersLimitNotice } from './bot-item-held-answers-notice'

/** Flushes live field IME text if needed, submits the bot item comment, and marks the sent text consumed before clearing. */
export function submitBotItemComment({
  online,
  photosUploading,
  micLive,
  fieldHandleRef,
  text,
  displayText,
  reconcileFieldText,
  pickedSkills,
  agent,
  imagePaths,
  replyingTo,
  onSend,
  t,
  setError,
  clearDraft
}: {
  online: boolean
  photosUploading: boolean
  micLive: boolean
  fieldHandleRef: RefObject<MobileNativeChatComposerFieldHandle | null>
  text: string
  displayText: string
  reconcileFieldText: (shown: string) => string
  pickedSkills: readonly BotItemCommentSkill[]
  agent: string
  imagePaths: readonly string[]
  replyingTo: string | null
  onSend: (
    text: string,
    paths: readonly string[],
    replyingTo: string | null,
    skills: readonly BotItemCommentSkill[]
  ) => BotItemHeldAnswersLimit | null
  t: Translate
  setError: (message: string) => void
  clearDraft: () => void
}): void {
  if (!online || photosUploading || micLive) {
    return
  }
  const { sendShown, sendText } = resolveMobileNativeChatLiveSendText({
    fieldHandleRef,
    value: text,
    displayText,
    reconcileFieldText
  })
  if (sendText.trim().length === 0 && imagePaths.length === 0) {
    return
  }
  let skills: BotItemCommentSkill[]
  try {
    skills = sentBotItemCommentSkills(sendText, pickedSkills, agent)
  } catch (error) {
    if (!(error instanceof SkillRefLimitError)) {
      throw error
    }
    // The phone chat's words for the same refusal.
    setError(
      t(
        'bots.items.skillLimit',
        'Message not sent. Keep at most {{limit}} selected skill files and try again.',
        { limit: MAX_SKILL_REFS }
      )
    )
    return
  }
  const limit = onSend(sendText.trim(), imagePaths, replyingTo, skills)
  // Refused, the comment stays in the box, saying why.
  if (limit) {
    setError(botItemHeldAnswersLimitNotice(t, limit))
    return
  }
  triggerSelection()
  fieldHandleRef.current?.markSent(sendShown)
  clearDraft()
}
