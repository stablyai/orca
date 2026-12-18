import { isAbsolute, relative, resolve, sep } from 'node:path'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import {
  getClaudeConfigDir,
  withClaudeConfigDir
} from '../../../shared/agent-accounts/claude/claude-config-dirs'
import { withManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import { invalidateClaudeLoginRenewalChecks } from '../runtime-auth/claude-login-renewal-due'
import { sameClaudeProfilePath } from '../profiles/setup/claude-profile-source'
import type {
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import {
  checkClaudeConfigFolder,
  claudeConfigFolderProblemMessage
} from '../profiles/claude-config-folder'
import type { ClaudeConfigDirRoutes } from '../profiles/routing/claude-profile-config-dirs'
import { getClaudeProfileRouter } from '../profiles/routing/claude-profile-installed-router'
import type {
  ClaudeAccountSettings,
  ClaudeAccountStore,
  ClaudeAccountUsage
} from './claude-account-selection'

type ConfigDirFields = Pick<
  ClaudeManagedAccountSummary,
  'configDir' | 'configDirChosen' | 'configDirProblem'
>

/** `~/.claude` reads faster than the full path in a settings row. */
function homeRelative(dir: string, userHome: string): string {
  const suffix = relative(userHome, resolve(dir))
  return suffix && suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix)
    ? `~${sep}${suffix}`
    : dir
}

async function configDirFields(
  dir: string,
  chosen: string | undefined,
  userHome: string
): Promise<ConfigDirFields> {
  const problem = chosen ? await checkClaudeConfigFolder(chosen) : null
  return {
    configDir: homeRelative(dir, userHome),
    ...(chosen ? { configDirChosen: true as const } : {}),
    ...(problem ? { configDirProblem: problem } : {})
  }
}

/** Adds each host account's config folder, and System default's, for Settings to show. */
export async function withClaudeConfigDirFields(
  state: ClaudeRateLimitAccountsState
): Promise<ClaudeRateLimitAccountsState> {
  const router = getClaudeProfileRouter()
  if (!router) {
    return state
  }
  const { configDirs, userHome } = router
  const [system, accounts] = await Promise.all([
    configDirFields(router.systemDefaultHome(), configDirs.chosen(null), userHome),
    Promise.all(
      state.accounts.map(async (account) =>
        account.managedAuthRuntime === 'wsl' || account.runsOnSystemDefault
          ? account
          : {
              ...account,
              ...(await configDirFields(
                configDirs.account(account.id),
                configDirs.chosen(account.id),
                userHome
              ))
            }
      )
    )
  ])
  return {
    ...state,
    accounts,
    systemDefaultConfigDir: system.configDir,
    ...(system.configDirChosen ? { systemDefaultConfigDirChosen: true } : {}),
    ...(system.configDirProblem ? { systemDefaultConfigDirProblem: system.configDirProblem } : {})
  }
}

/** Where the folder picker opens: the folder this account uses now. */
export function currentClaudeConfigDir(accountId: string | null): string | undefined {
  const configDirs = getClaudeProfileRouter()?.configDirs
  return accountId === null
    ? (configDirs?.systemDefault() ?? configDirs?.inherited())
    : configDirs?.account(accountId)
}

/** The folder to save, or null for the default; throws a message the user can act on. */
async function chosenClaudeConfigDir(
  configDirs: ClaudeConfigDirRoutes,
  dir: string
): Promise<string | null> {
  const trimmed = dir.trim()
  if (!isAbsolute(trimmed)) {
    throw new Error('Choose a folder by its full path.')
  }
  const problem = await checkClaudeConfigFolder(trimmed)
  if (problem) {
    throw new Error(claudeConfigFolderProblemMessage(trimmed, problem))
  }
  if (await configDirs.overlapsAccountFolders(trimmed)) {
    throw new Error("Orca's own account folders can't be used here.")
  }
  // An explicit default would still change Claude's Keychain identity, so store none.
  return sameClaudeProfilePath(trimmed, configDirs.inherited()) ? null : trimmed
}

function isHostAccount(store: ClaudeAccountStore, accountId: string): boolean {
  return store
    .getSettings()
    .claudeManagedAccounts.some(
      (saved) => saved.id === accountId && saved.managedAuthRuntime !== 'wsl'
    )
}

/** Settings patch that drops an account's record, display name, and config folder together. */
export function removedClaudeAccountSettingsPatch(
  remaining: ClaudeAccountSettings,
  accountId: string
): Partial<ClaudeAccountSettings> {
  const names = withManagedAccountDisplayName(
    remaining.managedAccountDisplayNames,
    'claude',
    accountId,
    null
  )
  const configDirs = withClaudeConfigDir(remaining.claudeConfigDirs, accountId, null)
  return {
    claudeManagedAccounts: remaining.claudeManagedAccounts.filter(
      (entry) => entry.id !== accountId
    ),
    ...(names ? { managedAccountDisplayNames: names } : {}),
    ...(configDirs ? { claudeConfigDirs: configDirs } : {})
  }
}

// Per-account save queue: keeps rollbacks isolated from concurrent saves without blocking on sign-in.
const pendingConfigDirSaves = new Map<string, Promise<unknown>>()

function serializeAccountConfigDirSave<T>(
  accountId: string | null,
  operation: () => Promise<T>
): Promise<T> {
  const key = accountId ?? ''
  const previous = pendingConfigDirSaves.get(key)
  const run = (previous ?? Promise.resolve()).then(operation)
  const tracked = run
    .then(
      () => undefined,
      () => undefined
    )
    .finally(() => {
      if (pendingConfigDirSaves.get(key) === tracked) {
        pendingConfigDirSaves.delete(key)
      }
    })
  pendingConfigDirSaves.set(key, tracked)
  return run
}

/** null accountId addresses System default; a null dir restores the default folder. */
export function saveClaudeConfigDir(
  store: ClaudeAccountStore,
  list: () => ClaudeRateLimitAccountsState,
  accountId: string | null,
  dir: string | null,
  effects?: {
    rateLimits: ClaudeAccountUsage
    refreshSystemDefaultUsage: () => void
    notifyChanged: () => void
  }
): Promise<ClaudeRateLimitAccountsState> {
  return serializeAccountConfigDirSave(accountId, () =>
    applyClaudeConfigDirSave(store, list, accountId, dir, effects)
  )
}

async function applyClaudeConfigDirSave(
  store: ClaudeAccountStore,
  list: () => ClaudeRateLimitAccountsState,
  accountId: string | null,
  dir: string | null,
  effects?: {
    rateLimits: ClaudeAccountUsage
    refreshSystemDefaultUsage: () => void
    notifyChanged: () => void
  }
): Promise<ClaudeRateLimitAccountsState> {
  const router = getClaudeProfileRouter()
  const onHost = (): boolean => accountId === null || isHostAccount(store, accountId)
  if (!router || !onHost()) {
    throw new Error('Config folders work only for Claude accounts on this computer.')
  }
  await router.configDirs.ready()
  const chosen = dir === null ? null : await chosenClaudeConfigDir(router.configDirs, dir)
  if (accountId === null && chosen !== null && router.configDirs.inheritsShellConfigDir()) {
    throw new Error(
      'Your shell sets CLAUDE_CONFIG_DIR. Remove it from your shell startup file to choose a folder here.'
    )
  }
  if (accountId !== null && chosen !== null && router.coveredBySystemDefault(accountId)) {
    throw new Error('This account uses System default until it signs in separately.')
  }
  // Re-read after the folder checks: the account may have been removed or another save landed.
  if (!onHost()) {
    throw new Error('That Claude account no longer exists.')
  }
  const before = store.getSettings().claudeConfigDirs
  const next = withClaudeConfigDir(before, accountId, chosen)
  if (!next) {
    return list()
  }
  store.updateSettings({ claudeConfigDirs: next }, { notifyListeners: true })
  try {
    // Re-point a set-up account now, so the next agent does not start on the old folder.
    if (accountId !== null) {
      await router.repointAccount(accountId)
    }
  } catch (error) {
    const current = store.getSettings().claudeConfigDirs
    if ((getClaudeConfigDir(current, accountId) ?? null) === chosen) {
      const restored = withClaudeConfigDir(
        current,
        accountId,
        getClaudeConfigDir(before, accountId) ?? null
      )
      store.updateSettings(
        {
          claudeConfigDirs: current === next && before === undefined ? before : (restored ?? before)
        },
        { notifyListeners: true }
      )
      // Re-point back now: a refused switch can leave links into the refused folder.
      if (accountId !== null) {
        await router.repointAccount(accountId).catch(() => {})
      }
    }
    throw error
  }
  // System default's folder decides whether a login-less account runs on it.
  router.publish()
  if (effects) {
    if (accountId === null) {
      invalidateClaudeLoginRenewalChecks()
      effects.rateLimits.evictInactiveClaudeCache(HOST_SYSTEM_DEFAULT_USAGE_IDS.claude)
      effects.rateLimits.deleteAccountReadings?.('claude', HOST_SYSTEM_DEFAULT_USAGE_IDS.claude)
      effects.refreshSystemDefaultUsage()
    }
    effects.notifyChanged()
  }
  return list()
}
