import type { Translate } from '../../../i18n/mobile-i18n'

/** One of several sentences in the card above the message box, with its full stop and the space after it. */
export function mobileNativeChatStateSentence(text: string, t: Translate): string {
  // A time that ends in an abbreviation ("2:30 p. m.") already closes its sentence.
  return t('chat.stateCard.sentence', '{{text}}. ', { text }).replace(/\.\.(\s*)$/, '.$1')
}
