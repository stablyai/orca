import type { Translate } from '@/i18n/use-translate'

/** Who uses the selected account next, while Antigravity is still signed in to another saved one. */
export function antigravityAccountUseNote(chatsUseIt: boolean, t: Translate): string {
  return chatsUseIt
    ? t('accounts.antigravity.chatsUse', 'Chats use this account')
    : t('accounts.antigravity.launchesUse', 'New Antigravity terminals use this account')
}
