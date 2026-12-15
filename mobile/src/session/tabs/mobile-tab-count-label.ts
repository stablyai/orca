import type { Translate } from '../../i18n/mobile-i18n'

export function mobileTabCountLabel(t: Translate, count: number): string {
  return count === 1
    ? t('session.tabBar.oneTab', '1 tab')
    : t('session.tabBar.tabCount', '{{count}} tabs', { count })
}
