import type { useTranslate } from '@/i18n/use-translate'
import type { BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'

/** What people get, under the list. With the whole team on it only "can": a Member, or anyone who has
 *  it through the team while that is paused, has less. */
export function teamShareWarning(
  t: ReturnType<typeof useTranslate>,
  name: string,
  host: string,
  everyone: Pick<BotTeamEveryoneView, 'on'> | null,
  levels: boolean
): string {
  if (levels) {
    return t(
      'bots.teamShare.accessWarningLevels',
      '{{name}} always uses your plan, files and accounts.',
      { name }
    )
  }
  return everyone?.on
    ? t(
        'bots.teamShare.accessWarningTeam',
        'People you share with can have the same access to {{host}} and your accounts as you.',
        { host }
      )
    : t(
        'bots.teamShare.accessWarning',
        'People you share with use {{host}} and your accounts through {{name}}, with the same access you have.',
        { name, host }
      )
}
