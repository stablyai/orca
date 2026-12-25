import type { Translate } from '@/i18n/use-translate'
import type { AntigravityChatAuthConfig } from '../../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'

/** Where a naming run's usage lands depends on the saved Antigravity sign-in method. */
export function antigravityNamingCopy(
  t: Translate,
  method: AntigravityChatAuthConfig['method'] | undefined
): string {
  switch (method) {
    case 'oauth-business':
      return t(
        'settings.chat.names.antigravityEnterprise',
        'Antigravity names chats from the first message using your Gemini Enterprise quota.'
      )
    case 'gemini-api-key':
      return t(
        'settings.chat.names.antigravityApiKey',
        'Antigravity names chats from the first message, billed to your Gemini API key.'
      )
    case 'agent-platform':
      return t(
        'settings.chat.names.antigravityAgentPlatform',
        'Antigravity names chats from the first message, billed to your Google Cloud project.'
      )
    case 'oauth-personal':
    case undefined:
      return t(
        'settings.chat.names.antigravityGoogle',
        'Antigravity names chats from the first message using your Google account’s Antigravity quota.'
      )
  }
}
