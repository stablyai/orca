import { defaultClaudeConfigDir, claudeConfigDirEnvPatch } from './claude-config-dir-pin'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { applyClaudeEnvPatch } from '../../../claude-accounts/runtime-auth/environment'
import type { ResolvedLaunchAccount } from '../../../../shared/agent-accounts/launch-account-ref'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { resolveStructuredClaudeAccountHomePath } from '../../../runtime/agent-session/environment/structured-agent-account-home'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { ORCAD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { isWslGuestProcessAsync } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'

/** A WSL host has no local router; its desktop sends the profile pointer for every account choice. */
export async function followsDesktopClaudeSelection(
  overlay: Record<string, string> | undefined,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  return (
    Boolean(overlay?.[CLAUDE_PROFILE_POINTER_ENV]) &&
    env[ORCAD_WSL_HOST_ENV] === '1' &&
    (await isWslGuestProcessAsync(env, platform))
  )
}

/** The account a launch runs under is the one it requests, else the current selection; the
 *  receipt records what it used. */
export async function prepareClaudeLaunchAccount(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false,
  requested?: ResolvedLaunchAccount | null
): Promise<ClaudeAccountRecipe> {
  const source = requested?.source ?? 'host'
  if (!router) {
    const home = followDesktopSelection ? defaultClaudeConfigDir(env) : recordHome
    return { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null, source }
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
    : {
        route: 'system',
        home,
        // Why: the child's config dir is the launch home pin, not only what the launch env held.
        configDir:
          claudeConfigDirEnvPatch(home, { env }).CLAUDE_CONFIG_DIR ?? env.CLAUDE_CONFIG_DIR ?? null,
        source
      }
}

/** Pins the account a launch would run under now, without preparing its folder: managed settings
 *  can refuse flags per account, so flag checks must ask as that account. */
export async function withClaudeLaunchAccountPin(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false,
  requested?: ResolvedLaunchAccount | null
): Promise<Record<string, string>> {
  const requestedHome =
    router && requested
      ? requested.kind === 'managed' && !router.coveredBySystemDefault(requested.accountId)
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
      : followDesktopSelection
        ? defaultClaudeConfigDir(env)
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

/** True once this chat has started before: a pin is a starting choice, so a resume, a relaunch or
 *  an automatic switch after a usage limit follows the current account selection instead. */
export function claudeChatHasLaunched(record: AgentSessionRecord): boolean {
  return (
    record.providerHandleChain.length > 0 ||
    record.launchedAccount !== undefined ||
    record.acquiredAccount !== undefined
  )
}

/** Asks once which account a first launch runs under, then pins and prepares as that account. */
export async function claudeLaunchAccountFor(
  router: ClaudeProfileRouter | undefined,
  resolve: ClaudeAccountResolver | undefined,
  record: AgentSessionRecord
) {
  // Asked on the first launch only; an explicit account that cannot be resolved is refused even
  // with no router. Later starts follow the host selection so a limit can move the chat.
  const requested = claudeChatHasLaunched(record) ? null : ((await resolve?.(record)) ?? null)
  if (requested && !router) {
    // Why: with no router the launch would run on the record's home, not the account it was pinned to.
    throw new Error('A pinned account cannot be applied: no Claude account router is available')
  }
  return {
    pin: (env: Record<string, string>, recordHome: string, followDesktopSelection = false) =>
      withClaudeLaunchAccountPin(router, env, recordHome, followDesktopSelection, requested),
    prepare: (env: Record<string, string>, recordHome: string, followDesktopSelection = false) =>
      prepareClaudeLaunchAccount(router, env, recordHome, followDesktopSelection, requested)
  }
}
