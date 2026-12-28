import type { Translate } from './mobile-i18n'

/** Some Hermes builds support Intl but omit ListFormat. */
export function formatList(
  t: Translate,
  items: readonly string[],
  intlLocale: string,
  options: Intl.ListFormatOptions
): string {
  if (items.length < 2) {
    return items[0] ?? ''
  }
  // oxlint-disable-next-line no-restricted-properties -- use the native formatter when available
  const { ListFormat } = Intl
  if (typeof ListFormat === 'function') {
    return new ListFormat(intlLocale, options).format(items)
  }

  const separator = t('common.listSeparator', ', ')
  const { type = 'conjunction', style } = options
  if (type === 'unit' || (type === 'conjunction' && style === 'narrow')) {
    return items.join(separator)
  }
  const prefix = items.slice(0, -1).join(separator)
  const head = intlLocale === 'en' && items.length > 2 ? `${prefix},` : prefix
  const last = items.at(-1)
  return type === 'disjunction'
    ? t('common.listOr', '{{head}} or {{last}}', { head, last })
    : t('common.listAnd', '{{head}} and {{last}}', { head, last })
}
