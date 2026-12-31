// The words for what only a bot's Admins may do, on a greyed control and on a call its host refused.
import { getIntlLocale, translate } from '@/i18n/i18n'
import {
  isBotTeamPausedRefusal,
  isBotViewOnlyRefusal,
  readBotMemberRefusal
} from '#shared/bots/sharing/bot-share-role'

const sentences = new Set<string>()

/** Whether an error's words are a refusal's, whatever carried them here. */
export const isMemberRefusalSentence = (words: unknown): boolean =>
  typeof words === 'string' && sentences.has(words)

/** What a refused call says; null when it was refused for something else. */
export function memberRefusalMessage(data: unknown): string | null {
  if (isBotTeamPausedRefusal(data)) {
    const paused = translate(
      'bots.member.teamPaused',
      "This agent's computer can't check your team right now. You can use it again once it can."
    )
    sentences.add(paused)
    return paused
  }
  if (isBotViewOnlyRefusal(data)) {
    const viewOnly = translate(
      'bots.member.viewOnly',
      'This agent is shared with you as View only.'
    )
    sentences.add(viewOnly)
    return viewOnly
  }
  const refusal = readBotMemberRefusal(data)
  return refusal ? botMemberSentence(refusal.admins) : null
}

/** The host's own sentence (`botMemberRefusalText`), in this app's language. */
export function botMemberSentence(admins: readonly string[]): string {
  const sentence =
    admins.length > 0
      ? translate('bots.member.askAdmin', 'Only an Admin can do this. Ask {{names}}.', {
          names: new Intl.ListFormat(getIntlLocale(), { type: 'disjunction' }).format(admins)
        })
      : translate('bots.member.adminOnly', 'Only an Admin can do this.')
  sentences.add(sentence)
  return sentence
}
