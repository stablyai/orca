import { getOptionalEmailAccountInlineLabel } from '../../../agent-accounts/managed-account-display-names'
import { cliLoginLabel } from '../../../agent-accounts/cli-login-label'
import type { AgentSessionUsageAccount } from './agent-session-account-usage'

export function agentSessionUsageAccountLabel(
  account: AgentSessionUsageAccount,
  t: (key: string, fallback: string, values?: Record<string, unknown>) => string,
  provider = 'codex'
): string {
  switch (account.kind) {
    case 'system': {
      const system =
        provider === 'claude' || provider === 'codex'
          ? cliLoginLabel(provider, t)
          : t('auto.components.status.bar.StatusBar.c676918adc', 'System default')
      return account.email ? `${system} · ${account.email}` : system
    }
    case 'managed':
      return getOptionalEmailAccountInlineLabel(
        account,
        provider === 'antigravity'
          ? t('components.native-chat.usage.googleAccount', 'Saved Google account')
          : provider === 'claude'
            ? t('components.native-chat.usage.claudeAccount', 'Claude account')
            : t('auto.lib.codex.session.restart.9f0b1c2d3e', 'Codex account')
      )
    case 'unknown':
      return account.reason === 'signedOut'
        ? t('components.native-chat.usage.signedOut', 'Not signed in')
        : t('components.native-chat.usage.unknown', 'Account unavailable')
    case 'shared':
      return (
        account.email || t('components.native-chat.usage.sharedAccount', 'Current shared account')
      )
    case 'billing': {
      switch (account.method) {
        case 'apiKey':
          return t('components.native-chat.usage.customAuth', 'API key or custom endpoint')
        case 'gemini-api-key':
          return t('components.native-chat.usage.geminiKey', 'Gemini API key')
        case 'agent-platform':
          return 'Google Agent Platform'
        case 'oauth-business': {
          const name = getOptionalEmailAccountInlineLabel(
            { email: account.email ?? null, displayName: account.displayName },
            ''
          )
          return name ? `Gemini Enterprise · ${name}` : 'Gemini Enterprise'
        }
      }
    }
  }
}
