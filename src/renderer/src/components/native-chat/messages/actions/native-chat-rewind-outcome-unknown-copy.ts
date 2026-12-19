import { translate } from '@/i18n/i18n'

// Own module so send hand-back can word it without loading every rewind sentence.
export function nativeChatRewindOutcomeUnknownCopy(): string {
  return translate(
    'components.native-chat.rewind.outcomeUnknown',
    "Quibo couldn't confirm whether the conversation went back to an earlier message. It checks before your next message is sent."
  )
}
