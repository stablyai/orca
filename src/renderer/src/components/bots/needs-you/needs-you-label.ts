import type { Translate } from '@/i18n/use-translate'

/** A needs-you count in words, for a tooltip or a screen reader. */
export function needsYouLabel(t: Translate, count: number): string {
  return count === 1
    ? t('bots.folders.one', '1 needs you')
    : t('bots.folders.many', '{{count}} need you', { count })
}
