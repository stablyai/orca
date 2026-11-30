import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { applyClaudeEnvPatch } from '../../../claude-accounts/runtime-auth/environment'
import type { ResolvedLaunchAccount } from '../../../../shared/agent-accounts/launch-account-ref'
import { claudeConfigDirEnvPatch } from './claude-config-dir-pin'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { resolveStructuredClaudeAccountHomePath } from '../../../runtime/agent-session/environment/structured-agent-account-home'

/** The account a launch runs under is the one it requests, else the current selection; the
 *  receipt records what it used. */
export async function prepareClaudeLaunchAccount(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  requested?: ResolvedLaunchAccount | null
): Promise<ClaudeAccountRecipe> {
  const source = requested?.source ?? 'host'
  if (!router) {
    return { route: 'system', home: recordHome, configDir: env.CLAUDE_CONFIG_DIR ?? null, source }
  }
  const preparation = await router.prepareLaunch(requested ?? undefined)
  // A requested System default must not be routed through the host's selected account.
  const home =
    preparation.provenance === 'system' && !requested
      ? await resolveStructuredClaudeAccountHomePath({
          launchEnv: env,
          wslDistro: null,
          getClaudeConfigDirectory: () => router.systemDefaultHome()
        })
      : preparation.configDir
  applyClaudeEnvPatch(env, preparation.envPatch)
  return preparation.provenance.startsWith('profile:')
    ? { route: 'managed', accountId: preparation.provenance.slice('profile:'.length), home, source }
    : { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null, source }
}

/** Pins the account a launch would run under now, without preparing its folder: managed settings
 *  can refuse flags per account, so flag checks must ask as that account. */
export async function withClaudeLaunchAccountPin(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  requested?: ResolvedLaunchAccount | null
): Promise<Record<string, string>> {
  const requestedHome =
    router && requested
      ? requested.kind === 'managed'
        ? router.accountHome(requested.accountId)
        : router.systemDefaultHome()
      : null
  const home = requestedHome
    ? requestedHome
    : router
      ? await resolveStructuredClaudeAccountHomePath({
          launchEnv: env,
          wslDistro: null,
          purpose: 'identity',
          getClaudeConfigDirectory: () => router.systemDefaultHome()
        })
      : recordHome
  return { ...env, ...claudeConfigDirEnvPatch(home, { env }) }
}

export type ClaudeAccountResolver = (
  record: AgentSessionRecord
) => Promise<ResolvedLaunchAccount | null>

export type ClaudeRequestedAccountDeps = {
  /** The account this session launches under instead of the host's selection; null follows it. */
  resolveRequestedAccount?: ClaudeAccountResolver
}

/** Asks once which account a session launches under, then pins and prepares as that account. */
export async function claudeLaunchAccountFor(
  router: ClaudeProfileRouter | undefined,
  resolve: ClaudeAccountResolver | undefined,
  record: AgentSessionRecord
) {
  // Asked on every launch: an explicit account that cannot be resolved is refused even with no router.
  const requested = (await resolve?.(record)) ?? null
  return {
    pin: (env: Record<string, string>, recordHome: string) =>
      withClaudeLaunchAccountPin(router, env, recordHome, requested),
    prepare: (env: Record<string, string>, recordHome: string) =>
      prepareClaudeLaunchAccount(router, env, recordHome, requested)
  }
}
