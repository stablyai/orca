import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { antigravityChatAuthMethodLabel } from './AntigravityChatAuthMethodItems'

/** What Antigravity chats bill when it is not a Google plan: the sign-in's name, a short form for
 *  the narrow status bar, how Google Cloud charges it, and name and charge in one line. Null under Google sign-in. */
export function antigravityChatBillingSource(
  method: string | null | undefined,
  t: Translate = translate
): { name: string; short: string; detail: string; label: string } | null {
  const name =
    method === 'gemini-api-key' || method === 'agent-platform'
      ? antigravityChatAuthMethodLabel(method, t)
      : null
  if (!name) {
    return null
  }
  const detail = t('accounts.antigravity.chatBillingDetail', 'Google Cloud, pay per use')
  return {
    name,
    short: t('accounts.antigravity.chatBillingShort', 'GCP'),
    detail,
    label: `${name} · ${detail}`
  }
}
