// The words for what only a bot's Admins may do, on a greyed control and on a call its host refused.
import { getIntlLocale, translate } from '@/i18n/i18n'
import { readBotMemberRefusal } from '#shared/bots/sharing/bot-share-role'

/** What a refused call says; null when it was refused for something else. */
export function memberRefusalMessage(data: unknown): string | null {
  const refusal = readBotMemberRefusal(data)
  return refusal ? botMemberSentence(refusal.admins) : null
}

/** The host's own sentence (`botMemberRefusalText`), in this app's language. */
export function botMemberSentence(admins: readonly string[]): string {
  return admins.length > 0
    ? translate('bots.member.askAdmin', 'Only an Admin can do this. Ask {{names}}.', {
        names: new Intl.ListFormat(getIntlLocale(), { type: 'disjunction' }).format(admins)
      })
    : translate('bots.member.adminOnly', 'Only an Admin can do this.')
}
