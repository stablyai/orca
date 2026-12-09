// How Who can ask names a person or app on the phone: #48052's app path first, then a guest's or
// external person's label in the phone's language when the cloud sent it apart from the name.
import type { BotMember } from '../../../src/shared/bot-types'
import type { Translate } from '../i18n/mobile-i18n'
import { phonePersonName, phonePersonParts } from './phone-person-suffixes'

type WhoCanAskNamed = Pick<BotMember, 'id' | 'name' | 'kind' | 'standing' | 'plainName'>

/** An app's name as Slack gives it, less the "(app)" its mark already says. */
function appName(member: WhoCanAskNamed): string {
  const name = member.name || member.id
  return name.replace(/\s*\(app\)$/i, '') || name
}

/** How a person or app reads here: an app without its "(app)"; a guest or external person with their
 *  label in the phone's language, when the cloud sent it apart from the name. */
export function whoCanAskName(member: WhoCanAskNamed, t: Translate): string {
  return member.kind === 'app' ? appName(member) : phonePersonName(t, member)
}

/** The same name in two parts for a one-line row: only `name` shortens, `label` stays whole. */
export function whoCanAskNameParts(
  member: WhoCanAskNamed,
  t: Translate
): { name: string; label: string } {
  return member.kind === 'app' ? { name: appName(member), label: '' } : phonePersonParts(t, member)
}

/** The name a face's initials come from: never a label. */
export function faceName(member: WhoCanAskNamed): string {
  if (member.kind === 'app') {
    return appName(member)
  }
  return member.standing && member.plainName ? member.plainName : member.name || member.id
}
