import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

/** Says that chats bill a key or gcloud, not the Google plan the meters show; null under Google sign-in. */
export function antigravityChatBillingWords(
  method: string | null | undefined,
  t: Translate = translate
): { tag: string; sentence: string } | null {
  if (method === 'gemini-api-key') {
    return {
      tag: t('accounts.antigravity.chatsBilledTagApiKey', 'Chats billed to API key'),
      sentence: t(
        'accounts.antigravity.chatsBilledToApiKey',
        'Antigravity chats on this host are billed to your Gemini API key, not to your Google plan.'
      )
    }
  }
  if (method === 'agent-platform') {
    return {
      tag: t('accounts.antigravity.chatsBilledTagGcloud', 'Chats billed to gcloud'),
      sentence: t(
        'accounts.antigravity.chatsBilledToGcloud',
        'Antigravity chats on this host are billed to your Google Cloud project, not to your Google plan.'
      )
    }
  }
  return null
}
