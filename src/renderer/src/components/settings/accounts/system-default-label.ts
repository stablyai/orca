import type { Translate } from '@/i18n/use-translate'

/** The one name for the login an agent already has on its machine, for every provider's row. */
export function systemDefaultLabel(t: Translate): string {
  return t('auto.components.settings.AccountsPane.f2a265f8c7', 'System default')
}
