import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { antigravityChatAuthMethodLabel } from './AntigravityChatAuthMethodItems'

/** What Antigravity chats bill when it is not a Google plan: the sign-in's name, and that name
 *  with how Google Cloud charges it. Null under Google sign-in. */
export function antigravityChatBillingSource(
  method: string | null | undefined,
  t: Translate = translate
): { name: string; label: string } | null {
  const name =
    method === 'gemini-api-key' || method === 'agent-platform'
      ? antigravityChatAuthMethodLabel(method, t)
      : null
  return name
    ? {
        name,
        label: t('accounts.antigravity.chatBillingSource', '{{source}} (GCP) · pay per use', {
          source: name
        })
      }
    : null
}
