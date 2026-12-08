import type { useTranslate } from '@/i18n/use-translate'
import type { PromptEnhancementFailure } from '../../../../../../shared/native-chat/input/composer/native-chat-prompt-enhancement'

export function promptEnhancementFailureText(
  code: PromptEnhancementFailure,
  translate: ReturnType<typeof useTranslate>
): string {
  switch (code) {
    case 'empty_input':
      return translate(
        'components.native-chat.composer.promptEnhance.empty',
        'Enter at least four characters to enhance your prompt.'
      )
    case 'input_too_long':
      return translate(
        'components.native-chat.composer.promptEnhance.tooLong',
        'Shorten your draft to 5,000 characters or fewer.'
      )
    case 'unsupported_content':
      return translate(
        'components.native-chat.composer.promptEnhance.unsupported',
        'Prompt enhancement supports plain text without mentions, commands, or attachments.'
      )
    case 'unconfigured':
      return translate(
        'components.native-chat.composer.promptEnhance.unconfigured',
        'The selected model is unavailable for prompt enhancement in this chat.'
      )
    case 'rate_limited':
      return translate(
        'components.native-chat.composer.promptEnhance.rateLimited',
        'Too many enhancement requests. Try again shortly.'
      )
    case 'timeout':
      return translate(
        'components.native-chat.composer.promptEnhance.timeout',
        'Prompt enhancement timed out. Try again.'
      )
    case 'canceled':
    case 'failed':
      return translate(
        'components.native-chat.composer.promptEnhance.failed',
        'Could not enhance the prompt. Try again.'
      )
  }
}
