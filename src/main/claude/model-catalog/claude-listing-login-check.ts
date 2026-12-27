import { AgentModelCatalogListingDeferredError } from '../../native-chat/agent-model-catalog/agent-model-catalog-failures'
import { asPlainRecord } from '#shared/validation/plain-record'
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

const NO_OWN_LOGIN_HOLD_MS = 15 * 60_000
const MAX_HELD_LAUNCHES = 16
const launchesWithoutOwnLogin = new Map<string, number>()

/** Listing without the saved login, for a command that may sign in some other way. */
export type ClaudeListingLogin = {
  env: Record<string, string>
  /** Set while the saved login must stay unused. */
  deferred?: { error: AgentModelCatalogListingDeferredError; launch: string }
}

export async function claudeListingLogin(
  env: Record<string, string>,
  launch: string,
  signal?: AbortSignal
): Promise<ClaudeListingLogin> {
  try {
    await skipWhileLoginRenewalDue(env, signal)
    return { env }
  } catch (error) {
    const held = Date.now() - (launchesWithoutOwnLogin.get(launch) ?? -Infinity)
    if (
      !(error instanceof AgentModelCatalogListingDeferredError) ||
      (held >= 0 && held < NO_OWN_LOGIN_HOLD_MS)
    ) {
      throw error
    }
    // Claude never renews the saved login beside this token, and a gateway token outranks it.
    return { env: { ...env, CLAUDE_CODE_OAUTH_TOKEN: 'unused' }, deferred: { error, launch } }
  }
}

/** Only a gateway token or another provider answers for the account that chats run on. */
export function claudeUsesOwnLogin(initialization: unknown): boolean {
  const account = asPlainRecord(asPlainRecord(initialization)?.account)
  return (
    account?.tokenSource === 'ANTHROPIC_AUTH_TOKEN' ||
    (typeof account?.apiProvider === 'string' && account.apiProvider !== 'firstParty')
  )
}

export function holdListingWithoutOwnLogin(launch: string): void {
  launchesWithoutOwnLogin.delete(launch)
  const oldest = launchesWithoutOwnLogin.keys().next().value
  if (launchesWithoutOwnLogin.size >= MAX_HELD_LAUNCHES && oldest !== undefined) {
    launchesWithoutOwnLogin.delete(oldest)
  }
  launchesWithoutOwnLogin.set(launch, Date.now())
}
