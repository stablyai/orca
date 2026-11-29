import type { Translate } from '@/i18n/use-translate'

/** What the Bots search status region speaks for a query: matches, paused matches, or both. */
export function botSidebarSearchAnnouncement(
  count: number,
  pausedCount: number,
  t: Translate
): string {
  const message =
    count === 0 && pausedCount > 0
      ? ''
      : count === 0
        ? t('bots.search.noMatches', 'No matches')
        : t('bots.search.matchCount', '{{count}} matches', {
            count,
            defaultValue_one: '{{count}} match'
          })
  const paused =
    pausedCount > 0
      ? t('bots.search.pausedMatches', '{{count}} paused matches', {
          count: pausedCount,
          defaultValue_one: '{{count}} paused match'
        })
      : null
  // One message when both are spoken, so a language can order and join them its own way.
  return message && paused
    ? t('bots.search.announcement', '{{matches}}. {{paused}}', { matches: message, paused })
    : message || paused || ''
}
