import { AgentModelCatalogListingDeferredError } from '../../native-chat/agent-model-catalog/agent-model-catalog-failures'
import {
  checkClaudeLogin,
  claudeRenewsStoredLogin,
  type ClaudeLoginCheck
} from '../../claude-accounts/runtime-auth/claude-login-renewal-due'

// Keep the saved list instead: a listing renewing the login can exit before saving it.
export async function skipWhileLoginRenewalDue(
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<ClaudeLoginCheck | undefined> {
  if (!claudeRenewsStoredLogin(env)) {
    return undefined
  }
  const login = await checkClaudeLogin(env, undefined, signal)
  if (login.due) {
    throw new AgentModelCatalogListingDeferredError('Claude login renewal is due')
  }
  return login
}
