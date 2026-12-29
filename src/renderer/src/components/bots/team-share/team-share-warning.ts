import type { useTranslate } from '@/i18n/use-translate'

/** What people get, under the list. "Can": a Member of the team, or anyone while the team is paused or
 *  can't be read, may have less. */
export function teamShareWarning(t: ReturnType<typeof useTranslate>, host: string): string {
  return t(
    'bots.teamShare.accessWarning',
    'People you share with can have the same access to {{host}} and your accounts as you.',
    { host }
  )
}
