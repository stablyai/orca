import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { isAbsolute } from 'node:path'
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../../../claude-accounts/sign-in/claude-account-folder'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import { readUserClaudeConfigDirAsSet } from '../../../claude-accounts/profiles/claude-profile-paths'
import { claudeProbeEnvAsync, type ClaudeChildEnvSources } from './claude-structured-child-env'
import {
  claudeAccountBindingUnavailable,
  claudeProfileMissing,
  claudeProfileSetupFailed
} from '../../../claude-accounts/profiles/routing/claude-profile-launch-errors'
import { isClaudeFolderLoginForAccount } from '../../../claude-accounts/selection/observed-claude-managed-login'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { validAccountId } from '../../../runtime/agent-session/records/agent-session-account-move'
import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import type { StructuredAgentLaunchBasis } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import {
  agentSessionAccountHome,
  agentSessionAccountHomesEqual
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { CLAUDE_STRUCTURED_AGENT } from '../claude-structured-agent-definition'
import {
  defaultClaudeConfigDir,
  claudeConfigDirEnvPatch,
  withoutInheritedClaudeConfigDir
} from './claude-config-dir-pin'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { prepareBoundClaudeLaunch, type ClaudeLaunchRouter } from './claude-bound-launch-account'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { sessionClaudeAccountBinding } from '../../../../shared/agent-accounts/claude/claude-session-account'
import type { ClaudeAccountBinding } from '../../../../shared/agent-accounts/claude/claude-account-binding'
import { installedClaudeLaunchBinding } from '../../../claude-accounts/selection/claude-workspace-account-binding'
import { applyClaudeLaunchPreparation } from '../../../claude-accounts/runtime-auth/environment'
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

/** The account a launch runs under is the chat's own account, else its project's bound account,
 *  else the current selection; the receipt records what it used. */
export async function prepareClaudeLaunchAccount(
  router: ClaudeLaunchRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false,
  workspaceId?: string,
  sessionAccount?: ClaudeAccountBinding | null
): Promise<ClaudeAccountRecipe> {
  const binding = installedClaudeLaunchBinding(workspaceId, sessionAccount)
  if (!router) {
    if (binding) {
      throw claudeAccountBindingUnavailable()
    }
    const home = followDesktopSelection ? defaultClaudeConfigDir(env) : recordHome
    return { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null }
  }
  if (binding) {
    return prepareBoundClaudeLaunch(router, binding, env)
  }
  const preparation = await router.prepareLaunch()
  const home =
    preparation.provenance === 'system'
      ? await resolveStructuredClaudeAccountHomePath({
          launchEnv: env,
          wslDistro: null,
          getClaudeConfigDirectory: () => router.systemDefaultHome()
        })
      : preparation.configDir
  applyClaudeLaunchPreparation(env, preparation)
  return preparation.provenance.startsWith('profile:')
    ? { route: 'managed', accountId: preparation.provenance.slice('profile:'.length), home }
    : { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null }
}

/** `prepareClaudeLaunchAccount` for a chat, on its own account or its workspace's. */
export function prepareClaudeChatAccount(
  record: AgentSessionRecord,
  ...launch: [ClaudeLaunchRouter | undefined, Record<string, string>, string, boolean]
): Promise<ClaudeAccountRecipe> {
  const account = sessionClaudeAccountBinding(record)
  return prepareClaudeLaunchAccount(...launch, record.location.workspaceId, account)
}

/** Pins the account a launch would run under now, without preparing its folder: managed settings
 *  can refuse flags per account, so flag checks must ask as that account. */
export async function withClaudeLaunchAccountPin(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false,
  workspaceId?: string,
  sessionAccount?: ClaudeAccountBinding | null
): Promise<Record<string, string>> {
  const home = await claudeLaunchAccountHome(
    router,
    env,
    recordHome,
    followDesktopSelection,
    workspaceId,
    sessionAccount
  )
  return { ...env, ...claudeConfigDirEnvPatch(home, { env }) }
}

/** The home a launch runs under now: its bound account, else the current selection, not the record's old home. */
export async function claudeLaunchAccountHome(
  router: Pick<ClaudeProfileRouter, 'systemDefaultHome'> | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection: boolean,
  workspaceId?: string,
  sessionAccount?: ClaudeAccountBinding | null
): Promise<string> {
  if (router) {
    return resolveStructuredClaudeAccountHomePath({
      launchEnv: env,
      wslDistro: null,
      ...(workspaceId ? { workspaceId } : {}),
      ...(sessionAccount ? { sessionAccount } : {}),
      purpose: 'identity',
      getClaudeConfigDirectory: () => router.systemDefaultHome()
    })
  }
  return followDesktopSelection ? defaultClaudeConfigDir(env) : recordHome
}

async function claudeTargetId(
  router: ClaudeProfileRouter,
  accountId: string | null,
  configDir: string | null
): Promise<{ accountId: string | null; learn?: () => void }> {
  if (accountId === null) {
    return { accountId }
  }
  const requireSaved = () => {
    const saved = router.savedAccount(accountId)
    if (!saved || saved.managedAuthRuntime === 'wsl' || saved.signedOutAt !== undefined) {
      throw claudeProfileMissing()
    }
    return saved
  }
  const saved = requireSaved()
  const selected = router.selectedProfile()?.accountId
  const read = async (dir: string | null) => {
    const observe = async () =>
      readClaudeFolderLoginAsync(await claudeStateFileAsync(dir ?? undefined, router.userHome))
    // A replaced file can finish an older read. Recheck its revision through the login cache.
    return (await observe()) && observe()
  }
  const managed = await read(router.accountHome(accountId))
  if (!managed && configDir && !isAbsolute(configDir)) {
    throw claudeProfileMissing()
  }
  const login = managed ?? (await read(configDir))
  if (!login || !isClaudeFolderLoginForAccount(router.savedAccounts(), requireSaved(), login)) {
    throw claudeProfileMissing()
  }
  return {
    accountId: managed ? accountId : null,
    // Save who this login is, unless the account or selection changed since it was read.
    learn: () => {
      const accounts = router.savedAccounts()
      const index = saved.claudeUser ? -1 : accounts.indexOf(saved)
      if (login.claudeUser && index !== -1 && selected === router.selectedProfile()?.accountId) {
        router.saveAccounts(accounts.with(index, { ...saved, claudeUser: login.claudeUser }))
      }
    }
  }
}

export async function checkClaudeTarget(
  target: TargetAccount,
  router: ClaudeProfileRouter | undefined,
  recipe: ClaudeAccountRecipe
): Promise<void> {
  if (!target.current() || !router || !recipe.home.trim()) {
    throw launchAccountFencedError()
  }
  const configDir = recipe.route === 'system' ? recipe.configDir : null
  const { accountId, learn } = await claudeTargetId(router, target.accountId, configDir)
  if (!target.current() || router !== getClaudeProfileRouter()) {
    throw launchAccountFencedError()
  }
  if (
    recipe.route === 'system'
      ? accountId !== null || recipe.home !== (configDir ?? router.systemDefaultHome())
      : accountId !== recipe.accountId || recipe.home !== router.accountHome(accountId)
  ) {
    throw launchAccountFencedError()
  }
  learn?.()
}

export async function prepareClaudeTarget(
  router: ClaudeProfileRouter | undefined,
  basis: StructuredAgentLaunchBasis,
  sources: ClaudeChildEnvSources,
  kept: boolean,
  followDesktopSelection: boolean
): Promise<ClaudeAccountRecipe | undefined> {
  const target = basis.targetAccount
  if (!target) {
    return undefined
  }
  if (
    !router ||
    kept ||
    followDesktopSelection ||
    basis.record.location.wslDistro !== null ||
    basis.record.provider !== 'claude' ||
    !target.current() ||
    !validAccountId(target.accountId)
  ) {
    throw launchAccountFencedError()
  }
  const configDir =
    readEnvironmentVariable(sources.overlay ?? {}, 'CLAUDE_CONFIG_DIR')?.trim() ||
    readUserClaudeConfigDirAsSet(sources.inheritedEnv) ||
    router.userConfigDir() ||
    null
  const { accountId } = await claudeTargetId(router, target.accountId, configDir)
  if (!target.current() || router !== getClaudeProfileRouter()) {
    throw launchAccountFencedError()
  }
  const home =
    accountId === null ? (configDir ?? router.systemDefaultHome()) : router.accountHome(accountId)
  if (
    basis.accountFence &&
    !agentSessionAccountHomesEqual(
      basis.accountFence,
      agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, home)
    )
  ) {
    throw launchAccountFencedError()
  }
  if (accountId !== null) {
    const prepared = await router.prepareAccount(accountId, 'launch').catch(() => {
      throw claudeProfileSetupFailed()
    })
    if (prepared !== home) {
      throw launchAccountFencedError()
    }
  }
  const recipe: ClaudeAccountRecipe =
    accountId === null
      ? { route: 'system', home, configDir }
      : { route: 'managed', accountId, home }
  await checkClaudeTarget(target, router, recipe)
  return recipe
}

export function claudeTargetEnv(
  env: Record<string, string>,
  recipe: ClaudeAccountRecipe
): Record<string, string> {
  const pinned = withoutInheritedClaudeConfigDir(env)
  applyClaudeLaunchPreparation(
    pinned,
    recipe.route === 'managed'
      ? { provenance: `profile:${recipe.accountId}`, envPatch: { CLAUDE_CONFIG_DIR: recipe.home } }
      : { provenance: 'system', envPatch: { CLAUDE_CONFIG_DIR: recipe.configDir ?? undefined } }
  )
  return pinned
}

export async function claudeAccountProbe(
  sources: ClaudeChildEnvSources,
  cwd: string,
  router: ClaudeProfileRouter | undefined,
  recordHome: string,
  followDesktopSelection: boolean,
  bound: ClaudeAccountRecipe | undefined,
  record: AgentSessionRecord
) {
  const env = await claudeProbeEnvAsync(sources)
  return {
    command: sources.command,
    prefixArgs: sources.prefixArgs,
    cwd,
    env: bound
      ? claudeTargetEnv(env, bound)
      : await withClaudeLaunchAccountPin(
          router,
          env,
          recordHome,
          followDesktopSelection,
          record.location.workspaceId,
          sessionClaudeAccountBinding(record)
        )
  }
}
