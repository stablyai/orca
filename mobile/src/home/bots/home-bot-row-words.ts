import type { Translate } from '../../i18n/mobile-i18n'

/** What a bot's Needs you count is made of: "1 question · 1 access request · 2 workers". */
export function waitsLine(
  waits: {
    asks: number
    access: number
    workers: number
    items: number
  },
  t: Translate
): string {
  return [
    waits.asks > 0
      ? t('home.bots.waits.questions', '{{count}} questions', {
          count: waits.asks,
          defaultValue_one: '{{count}} question'
        })
      : null,
    waits.access > 0
      ? t('home.bots.waits.access', '{{count}} access requests', {
          count: waits.access,
          defaultValue_one: '{{count}} access request'
        })
      : null,
    waits.workers > 0
      ? t('home.bots.waits.workers', '{{count}} workers', {
          count: waits.workers,
          defaultValue_one: '{{count}} worker'
        })
      : null,
    waits.items > 0
      ? t('home.bots.waits.items', '{{count}} items', {
          count: waits.items,
          defaultValue_one: '{{count}} item'
        })
      : null
  ]
    .filter(Boolean)
    .join(' · ')
}

/** A bot's computer opens its settings for phones, through the route this read took; absent on a
 *  kept row, so its settings wait for a live read. */
export type SettingsOffer = { takesSettings?: true }

export function settingsOffer(answer: { takesItems?: true }): SettingsOffer {
  return answer.takesItems ? { takesSettings: true } : {}
}
