import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import type { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import { hasStoredCodexSubscription } from '../../codex-accounts/credentials/managed-codex-auth-readiness'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readClaudeOAuthCredentials } from '../../rate-limits/providers/claude/claude-oauth-credentials'

export async function capacitySystemAccount(
  provider: 'claude' | 'codex',
  router?: ClaudeProfileRouter
): Promise<ClaudeManagedAccount | CodexManagedAccount | null> {
  const common = {
    id: HOST_SYSTEM_DEFAULT_USAGE_IDS[provider],
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
  if (provider === 'claude') {
    const login = await router?.systemDefaultLoginAsync()
    if (!login || !router) {
      return null
    }
    const credential = await readClaudeOAuthCredentials({
      credentialsFileConfigDir: router.systemDefaultHome(),
      keychainConfigDir: router.userConfigDir(),
      unsuffixedKeychainFallback: true
    })
    if (!(credential.token || credential.hasRefreshableCredentials)) {
      return null
    }
    return login
      ? { ...common, ...login, managedAuthPath: '', authMethod: 'subscription-oauth' }
      : null
  }
  const home = getSystemCodexHomePath()
  const auth = await readFile(join(home, 'auth.json'), 'utf8').catch(() => null)
  return auth && hasStoredCodexSubscription(auth)
    ? { ...common, email: '', managedHomePath: home }
    : null
}
