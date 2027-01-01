import type { Translate } from '../i18n/mobile-i18n'

export function expiredCodeMessage(t: Translate): string {
  return t(
    'app.pairing.codeExpired',
    'This code expired or was already used. Show a new one on your computer.'
  )
}
