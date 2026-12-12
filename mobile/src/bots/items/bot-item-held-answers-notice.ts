import type { BotItemHeldAnswersLimit } from '../../../../src/shared/bots/bot-item-held-answers'
import type { Translate } from '../../i18n/mobile-i18n'

/** Why an answer was kept back: the comment it goes in would pass one comment's limit. */
export function botItemHeldAnswersLimitNotice(
  t: Translate,
  { kind, max, alone, withNote }: BotItemHeldAnswersLimit
): string {
  if (kind === 'text' && withNote) {
    return t(
      'bots.items.ask.noteTextLimit',
      'The answers and note share a {{max}}-character limit. Shorten them and try again.',
      { max }
    )
  }
  if (kind === 'text' && alone) {
    return t(
      'bots.items.commentTextLimit',
      'A comment takes up to {{max}} characters. Shorten it and try again.',
      { max }
    )
  }
  if (kind === 'text') {
    return t(
      'bots.items.ask.heldTextLimit',
      'Your answers go as one comment, which takes up to {{max}} characters. Shorten an answer and try again.',
      { max }
    )
  }
  return kind === 'images'
    ? t(
        'bots.items.ask.heldImagesLimit',
        'Your answers go as one comment, which takes up to {{max}} photos. Remove some and try again.',
        { max }
      )
    : t(
        'bots.items.ask.heldSkillsLimit',
        'Your answers go as one comment, which takes up to {{max}} skills. Remove some and try again.',
        { max }
      )
}
