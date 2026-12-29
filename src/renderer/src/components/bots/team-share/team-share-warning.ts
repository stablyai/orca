import type { useTranslate } from '@/i18n/use-translate'
import type { BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'

/** What people get, under the list; with the whole team on it, whom of them that is true for. */
export function teamShareWarning(
  t: ReturnType<typeof useTranslate>,
  name: string,
  host: string,
  everyone: Pick<BotTeamEveryoneView, 'on'> | null
): string {
  return everyone?.on
    ? t(
        'bots.teamShare.accessWarningTeam',
        'Team admins, and people you add from outside the team, have the same access to {{host}} and your accounts as you.',
        { host }
      )
    : t(
        'bots.teamShare.accessWarning',
        'People you share with use {{host}} and your accounts through {{name}}, with the same access you have.',
        { name, host }
      )
}
