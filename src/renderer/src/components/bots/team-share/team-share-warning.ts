import type { useTranslate } from '@/i18n/use-translate'
import type { BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'

/** What people get, under the list. With the whole team on it only "can": a Member, or anyone of the
 *  team while it is paused, has less. Not readable, it may be on, and nobody has all of it. */
export function teamShareWarning(
  t: ReturnType<typeof useTranslate>,
  name: string,
  host: string,
  everyone: Pick<BotTeamEveryoneView, 'on' | 'readable'> | null
): string {
  return everyone && (everyone.on || !everyone.readable)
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
