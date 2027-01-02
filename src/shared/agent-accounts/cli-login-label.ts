import { getProviderDisplayName } from '../agent-usage/display/usage-provider-windows'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

/** Names the login the agent's own CLI uses on a host, as opposed to an account saved in Orca. */
export function cliLoginLabel(provider: 'claude' | 'codex' | 'antigravity', t: Translate): string {
  return t('accounts.cliLogin.name', '{{agent}} CLI login', {
    agent: getProviderDisplayName(provider)
  })
}
