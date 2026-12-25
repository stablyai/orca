import { getIntlLocaleForCopy } from '@/i18n/i18n'

const MAX_NAMED_ITEMS = 3

/** Name up to three items in `sentenceKey`'s language; each caller words its own overflow so existing translations stay keyed. */
export function joinDocPreviewNamedItems(
  items: string[],
  sentenceKey: string,
  formatOverflow: (named: string, remainder: number) => string
): string {
  const named = items.slice(0, MAX_NAMED_ITEMS)
  const remainder = items.length - named.length
  if (remainder > 0) {
    return formatOverflow(named.join(', '), remainder)
  }
  return new Intl.ListFormat(getIntlLocaleForCopy(sentenceKey), { type: 'conjunction' }).format(
    named
  )
}
